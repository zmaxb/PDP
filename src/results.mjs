export class Blocked extends Error {}

export function succeeded(status) {
    return status === 'PASS' || status === 'WARN';
}

function identity(tree, ctx) {
    const { id, path, profile } = tree;
    const target = ctx.request.targets.get(profile)?.execution ?? ctx.request.execution;
    return { id, path, profile, application: target.profile.application };
}

function notRun(tree, ctx) {
    const item = { ...identity(tree, ctx), status: 'NOT_RUN' };
    if (tree.children.length) item.children = tree.children.map(child => notRun(child, ctx));
    return item;
}

function aggregate(result, item) {
    if (item.status === 'FAIL' || (item.status === 'BLOCKED' && result.status !== 'FAIL')) {
        result.status = item.status;
        result.error = item.error;
        result.impact = item.impact;
    } else if (item.status === 'WARN' && succeeded(result.status)) {
        result.status = 'WARN';
        result.warning = [result.warning, item.warning].filter(Boolean).join('\n');
        result.impact = 'The operation completed with warnings in the reported blocks.';
    }
}

export function executeTree(tree, ctx) {
    const started = performance.now();
    const result = { ...identity(tree, ctx), status: 'PASS' };
    if (tree.children.length) {
        result.children = [];
        const shared = tree.independent === true && { candidate: ctx.candidate, outputs: ctx.outputs, inputs: new Map(ctx.outputs) };
        for (const child of tree.children) {
            if (shared) {
                ctx.candidate = shared.candidate;
                ctx.outputs = new Map(shared.inputs);
            }
            const item = !ctx.stopped && (succeeded(result.status) || tree.independent === true)
                ? executeTree(child, ctx) : notRun(child, ctx);
            result.children.push(item);
            aggregate(result, item);
            if (shared) {
                ctx.candidate = shared.candidate;
                for (const [path, output] of ctx.outputs) shared.outputs.set(path, output);
                ctx.outputs = shared.outputs;
            }
        }
        if (result.children.every(item => item.status === 'SKIPPED')) result.status = 'SKIPPED';
        result.durationMs = performance.now() - started;
        return result;
    }

    const { project, request, state } = ctx;
    const execution = request.targets.get(tree.profile)?.execution ?? request.execution;
    const previous = state.steps[tree.path];
    const block = { request, execution, candidate: structuredClone(ctx.candidate), outputs: ctx.outputs, previous };
    const persist = () => {
        try {
            project.checkpoint?.save(structuredClone(state));
        } catch (error) {
            ctx.stopped = true;
            throw new Error('Checkpoint failed: ' + error.message);
        }
    };
    let attempted = false;
    try {
        let output;
        if (previous && (succeeded(previous.status) || previous.status === 'SKIPPED')) {
            output = previous.output;
            result.reused = true;
        } else {
            if (previous?.uncertain) {
                output = project.reconcile?.(block, tree);
                if (output == null) throw new Blocked('Unknown prior effect for ' + tree.id);
                if (output !== false) result.reused = true;
            }
            if (!result.reused) {
                if (tree.needs?.length && !project.resolve) throw new Blocked('Missing resolver for ' + tree.needs.join(', '));
                const resolved = project.resolve?.(block, tree);
                if (resolved === false || resolved?.then) throw new Blocked('Unresolved prerequisites for ' + tree.id);
                state.steps[tree.path] = { ...previous, uncertain: true };
                persist();
                attempted = true;
                output = project.actions[tree.action](block, tree.id, tree);
            }
        }
        if (!output || typeof output !== 'object' || Array.isArray(output) || output.then)
            throw new Error('Missing success evidence for ' + tree.id);
        result.output = output;
        if (output.status === 'SKIPPED' && !output.error && output.reason?.trim() && tree.allowSkip === true) {
            result.status = 'SKIPPED';
            result.reason = output.reason;
        } else if (output.error || (output.status !== undefined && !succeeded(output.status))) {
            result.status = output.status === 'BLOCKED' ? 'BLOCKED' : 'FAIL';
            result.error = output.error || 'Required action returned ' + output.status;
        } else {
            const valid = project.confirmed(tree.action, output, structuredClone(ctx.candidate), request, tree, block);
            if (valid !== true) {
                const message = 'Missing or invalid evidence for ' + tree.id;
                if (result.reused) throw new Blocked(message);
                throw new Error(message);
            }
            if ((output.status === 'WARN' || output.warning) && !output.warning?.trim())
                throw new Error('Missing warning details for ' + tree.id);
            if (output.warning?.trim()) {
                result.status = 'WARN';
                result.warning = output.warning;
                result.impact = output.impact || 'The block completed successfully with the reported warning.';
            }
            if (output.candidate !== undefined) ctx.candidate = structuredClone(output.candidate);
            ctx.outputs.set(tree.path, output);
        }
        if (output.reused === true) result.reused = true;
    } catch (error) {
        delete result.reused;
        result.status = error instanceof Blocked ? 'BLOCKED' : 'FAIL';
        result.error = error.message;
    }
    if (!succeeded(result.status) && result.status !== 'SKIPPED')
        result.impact = result.output?.impact || tree.id + ' did not complete. Dependent work stopped.';
    if (attempted || (result.reused && succeeded(result.status) && previous?.uncertain)) {
        const uncertain = !succeeded(result.status) && result.status !== 'SKIPPED' &&
            (result.output?.uncertain ?? true);
        state.steps[tree.path] = { status: result.status, output: result.output, error: result.error, uncertain };
        try {
            persist();
        } catch (error) {
            result.status = 'FAIL';
            result.error = [result.error, error.message].filter(Boolean).join('\n');
            result.impact = 'Progress could not be saved. Check external effects before continuation.';
        }
    }
    result.durationMs = performance.now() - started;
    return result;
}
