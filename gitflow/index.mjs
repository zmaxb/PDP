import { readFileSync, rmSync } from 'node:fs';
import { Blocked, pdp, succeeded } from '../src/pdp.mjs';
import { checkInputs, gitAt, ownedSource, prepare, repository, require, squash } from './source.mjs';
import { checkoutMatches, productionSource, publish, reconcilePublication, syncLocalDev } from './publication.mjs';

import { squashText } from '../conventions/index.mjs';
import { commitFeatures, confirmCommits } from './commit.mjs';
import { featureStatus, formatStatus } from './status.mjs';
import { pruneFeatures } from './prune.mjs';
export { commitFeatures, confirmCommits, pruneFeatures };

export const aliases = JSON.parse(readFileSync(new URL('aliases.json', import.meta.url)));
export const contracts = JSON.parse(readFileSync(new URL('contracts.json', import.meta.url)));
const options = {};
for (const name of ['scope', 'artifact', 'sha', 'message']) options[name] = { type: 'string' };
for (const name of ['branch', 'components']) options[name] = { type: 'string', multiple: true };
for (const name of ['commit', 'integration', 'e2e', 'all-features', 'no-tests', 'no-basic']) options[name] = { type: 'boolean' };

export function gitFlow(project) {
    const repo = repository(project);
    repo.message = project.message ?? (project.squash && squashText(project.squash, project.conventions));
    const { production, checkpoint } = project;
    const library = { ...contracts, ...project.contracts };
    const commands = {};
    // Standalone tools need a source too. Nested references already consume the enclosing candidate.
    for (const id of ['build/prev', 'build/dev', 'build/prod', 'public/dev', 'public/prod',
        'test/prev', 'test/dev', 'test/prod']) {
        const { environment, standaloneEnvironment, inputs, source, defaultInputs } = library[id];
        commands[id] = 'standalone/' + id;
        library[commands[id]] = { environment: environment ?? standaloneEnvironment, inputs, source, defaultInputs,
            steps: ['prepare/source', id] };
    }
    for (const [id, contract] of Object.entries(library)) {
        if (contract.action !== 'test' || contract.stepOnly) continue;
        const { inputs, standaloneEnvironment, source, optional } = contract;
        commands[id] = 'standalone/' + id;
        library[commands[id]] = { environment: standaloneEnvironment, inputs, source: source ?? 'features',
            defaultInputs: optional ? { [optional]: true } : {}, steps: ['prepare/source', id] };
        if (optional) for (const environment of ['prev', 'dev', 'prod']) {
            const key = 'suite/' + environment + '-' + optional;
            library[key] = { ...library[commands[id]], environment, source: environment === 'prev' ? 'features' : 'base' };
        }
    }
    library['prepare/source'] = { action: 'prepare', stepOnly: true, partial: true };
    const actions = {
        ...project.actions,
        prune: () => pruneFeatures(repo),
        commit: block => commitFeatures(repo, block.request, project.commitMessages, project.conventions),
        prepare(block, id) {
            if (block.request.values.commit) block.request.commitInputs = block.outputs.get(block.request.tree.children.find(step => step.action === 'commit')?.path)?.inputs;
            return id === 'prepare/prod' ? productionSource(repo, block.request, production) : prepare(repo, block);
        },
        squash(block) {
            checkInputs(repo, block.candidate);
            try {
                return squash(repo, block);
            } catch (error) {
                if (error instanceof Blocked) return { status: 'BLOCKED', error: error.message, uncertain: false };
                throw error;
            }
        },
        publish: block => publish(repo, block, production),
        syncLocalDev: block => syncLocalDev(repo, block.candidate),
    };
    return {
        ...project, aliases, actions, commands: { ...commands, ...project.commands },
        options: { ...options, ...project.options },
        read(id) {
            const contract = Object.hasOwn(library, id) && library[id];
            if (!contract) throw new Blocked('Unknown operation ' + id);
            return contract.action === 'prepare' ? { ...contract, git: project.git } : contract;
        },
        resolve(block, step) {
            if (['syncLocalDev', 'commit', 'prune'].includes(step.action)) return;
            const { candidate } = block;
            if (step.action === 'prepare') {
                const { main, dev, feature, remote } = project.git;
                require(main && dev && main !== dev && remote && feature, 'Missing or incompatible GitFlow branch settings.');
                require(!(block.request.values.branch && block.request.values['all-features']), 'Choose one branch selection.');
                require(typeof project.confirmed === 'function', 'Missing project evidence checker.');
            }
            if (candidate) {
                require(checkoutMatches(candidate), 'Candidate checkout changed before ' + step.id);
                if (step.action === 'deploy' || (step.action === 'public' && candidate.published)) checkInputs(repo, candidate);
            }
            if (step.needs.length) require(project.resolve, 'Missing resolver for ' + step.needs.join(', '));
            return project.resolve?.(block, step);
        },
        confirmed(action, output, candidate, request, step, block) {
            if (action === 'prune') return !!output.revision && Array.isArray(output.branches);
            if (action === 'commit') return confirmCommits(repo, output);
            if (action === 'syncLocalDev') return output.revision === candidate.revision &&
                (output.local === candidate.revision || output.status === 'WARN' && !!output.warning);
            if (!['prepare', 'squash', 'publish'].includes(action)) {
                require(output.candidate === undefined, 'Only GitFlow steps may replace the pinned candidate.');
                return project.confirmed(action, output, candidate, request, step, block);
            }
            const next = output.candidate;
            ownedSource(repo, next.source);
            if (output.revision !== next.revision ||
                gitAt(next.source, 'rev-parse', next.revision + '^{tree}') !== next.tree) return false;
            if (action === 'prepare') return next.inputs.length > 0;
            if (candidate.tree !== next.tree || candidate.source !== next.source) return false;
            if (action === 'publish') return repo.tip(next.branch) === next.revision;
            return next.revision === next.base || gitAt(next.source, 'show', '-s', '--format=%P', next.revision) === next.base;
        },
        reconcile(block, step) {
            if (step.action === 'syncLocalDev') {
                const { branch, revision } = block.candidate;
                const local = repo.git('rev-parse', '--verify', 'refs/heads/' + branch);
                return local === revision ? { revision, local } : false;
            }
            if (step.action === 'publish') return reconcilePublication(repo, block, production);
            return project.reconcile?.(block, step);
        },
        checkpoint: checkpoint && {
            load: profile => checkpoint.load(profile),
            save: state => checkpoint.save(state),
            applicable(state, request) {
                const steps = Object.values(state.steps);
                const latest = steps.filter(s => s.output?.candidate).at(-1)?.output.candidate;
                if (latest) {
                    ownedSource(repo, latest.source);
                    const publishing = request.tree.children.find(s => s.action === 'publish');
                    if (!state.steps[publishing?.path]?.uncertain) {
                        checkInputs(repo, latest);
                        require(checkoutMatches(latest), 'Saved candidate checkout changed.');
                    }
                }
                return checkpoint.applicable(state, request);
            },
        },
    };
}

// A read-only query has no execution profile, candidate or checkpoint.
export function statusQuery(args, project, catalog = aliases) {
    if (!['status', '-status'].includes(args[0])) return;
    if (args.length !== 1 || (args[0] === '-status' && (catalog.status?.args?.length !== 1 || catalog.status.args[0] !== 'status')))
        return { id: 'status', status: 'BLOCKED', error: 'Expected status without arguments.' };
    try {
        const branches = featureStatus(project);
        return { id: 'status', status: 'PASS', output: { branches }, text: formatStatus(branches, project.git.feature) };
    } catch (error) {
        return { id: 'status', status: 'BLOCKED', error: error.message };
    }
}

// The project owns durable state. Retain the checkout on interruption or explicit source preparation.
export function runGitFlow(args, project, announce) {
    const status = statusQuery(args, project);
    if (status) return status;
    if (args[0] && !args[0].startsWith('-')) {
        const parts = args[0].split('/');
        const environment = parts[1] ?? args[1];
        const flags = args.filter(arg => arg === '--integration' || arg === '--e2e');
        if (parts[0] === 'test' && ['prev', 'dev', 'prod'].includes(environment) && flags.length === 1) {
            args = ['suite/' + environment + '-' + flags[0].slice(2),
                ...args.slice(parts.length === 1 ? 2 : 1).filter(arg => arg !== flags[0])];
        }
        if (!args.includes('--component')) args = args.map(arg => arg.replace(/^--components(?==|$)/, '--component'));
    }
    const result = pdp(args, gitFlow(project), announce);
    const source = result.children?.find(step => step.output?.candidate)?.output.candidate.source;
    if ((source || result.id === 'prune/dev' || result.id?.startsWith('commit/')) && succeeded(result.status)) {
        try {
            const folder = source && ownedSource(project, source);
            project.checkpoint?.complete?.(result);
            if (folder) rmSync(folder, { recursive: true });
        } catch (error) {
            return { ...result, status: 'FAIL', error: error.message, impact: 'GitFlow workspace finalization failed.' };
        }
    }
    return result;
}
