import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { command, plan } from './inputs.mjs';
import { require } from './profiles.mjs';
import { executeTree, succeeded } from './results.mjs';

export { command, plan };
export { Blocked, succeeded } from './results.mjs';

function resolveCommand(args, project, announce) {
    if (args[0]?.startsWith('-') && !args[0].startsWith('--')) {
        const name = args[0].slice(1);
        const alias = Object.hasOwn(project.aliases ?? {}, name) && project.aliases[name];
        require(args.length === 1 && Array.isArray(alias?.args) && alias.description?.trim(),
            'Undefined alias or extra arguments: ' + args[0]);
        announce?.(args[0], alias.description);
        args = alias.args;
    }
    return command(args, project);
}

export function pdp(args, project, announce) {
    const started = performance.now();
    let id, profiles, components;
    try {
        const resume = args[0] === '--resume';
        const store = project.checkpoint;
        if (store) require(['load', 'save', 'applicable'].every(key => typeof store[key] === 'function'),
            'Missing checkpoint load, save or applicability function.');
        if (resume) require(args.length === 1 || (args.length === 3 && args[1] === '--profile' && args[2]),
            'Use --resume with optional --profile ID.');
        const pending = resume && store?.load(args[2]);
        if (resume) require(pending?.input, 'No pending PDP operation.');
        const input = resume ? pending.input : resolveCommand(args, project, announce);
        id = input.id;
        const request = plan(id, input.values, project);
        profiles = [request.execution.profile.id, ...request.targets.keys()];
        components = request.execution.components;
        require(typeof project.confirmed === 'function', 'Missing project confirmation function.');
        const bindings = [request.execution, ...Array.from(request.targets.values(), t => t.execution)];
        const snapshot = JSON.parse(JSON.stringify({ tree: request.tree, values: request.values, bindings }));
        if (resume) {
            require(!args[2] || args[2] === profiles[0], 'Pending profile does not match.');
            require(isDeepStrictEqual(snapshot, pending.snapshot), 'Operation inputs or bindings changed.');
            require(store.applicable(pending, request) === true, 'Saved inputs no longer apply.');
        }
        const state = resume ? pending : { input, snapshot, steps: {} };
        const result = executeTree(request.tree, { project, request, state, outputs: new Map() });
        return { ...result, profiles, components, durationMs: performance.now() - started };
    } catch (error) {
        return { id, profiles, components, status: 'BLOCKED', error: error.message,
            impact: 'The requested operation could not proceed.',
            durationMs: performance.now() - started };
    }
}

export function summary(result) {
    const rows = ['| Stage | Result | Duration |', '| --- | --- | ---: |'];
    function row(name, item) {
        const time = Number.isFinite(item.durationMs) ? item.durationMs.toFixed(2) + ' ms' : '—';
        rows.push('| ' + name + ' | ' + item.status + ' | ' + time + ' |');
    }
    function visit(item) {
        if (item.children) return item.children.forEach(visit);
        if (item.path) row(item.id + ' (' + item.profile + ')' + (item.reused ? ' [reused]' : ''), item);
    }
    visit(result);
    row('Total', result);
    return rows.join('\n');
}

async function main() {
    const [file, ...args] = process.argv.slice(2);
    if (!file) {
        console.error('Usage: node src/pdp.mjs PROJECT.mjs COMMAND [OPTIONS]');
        process.exitCode = 2;
    } else {
        const { default: project } = await import(pathToFileURL(resolve(file)).href);
        const result = pdp(args, project, (alias, description) => console.error(alias, description));
        console.log(JSON.stringify(result));
        console.error(summary(result));
        if (!succeeded(result.status)) process.exitCode = 1;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
