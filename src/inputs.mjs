import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { require, resolveProfiles } from './profiles.mjs';

export function command(args, project) {
    const options = { profile: { type: 'string' }, application: { type: 'string' },
        component: { type: 'string', multiple: true }, ...project.options };
    const { values, positionals, tokens } = parseArgs({ args, options, allowPositionals: true, tokens: true });
    const flags = tokens.filter(token => token.kind === 'option' && !options[token.name].multiple).map(token => token.name);
    require(new Set(flags).size === flags.length, 'Duplicate option.');
    const parts = positionals.join('/').split('/');
    if (parts.length === 3 && !Object.hasOwn(project.commands ?? {}, parts.join('/'))) {
        require(!values.scope, 'Choose one target.');
        values.scope = parts.pop();
    }
    const key = parts.join('/');
    const id = Object.hasOwn(project.commands ?? {}, key) ? project.commands[key] : key;
    require(id && parts.every(Boolean), 'Supply an operation ID.');
    return { id, values };
}

export function definition(directory, id) {
    require(/^[a-z]+(?:\/[a-z][a-z0-9-]*)*$/.test(id), 'Invalid operation ID.');
    let text;
    try {
        text = readFileSync(join(directory, id + '.md'), 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') throw new Error('Unsupported PDP operation ' + id);
        throw error;
    }
    const match = /^```json\n([\s\S]*?)\n```$/m.exec(text);
    require(match, 'Missing contract for ' + id);
    return JSON.parse(match[1]);
}

export function plan(id, values, project) {
    const read = name => {
        const contract = project.read ? project.read(name) : definition(project.operations, name);
        require(contract && (contract.action ? !contract.steps : Array.isArray(contract.steps)), 'Invalid contract for ' + name);
        return contract;
    };
    const root = read(id);
    require(!root.stepOnly, id + ' requires its enclosing operation.');
    const environment = root.environment ?? root.standaloneEnvironment;
    for (const [name, value] of Object.entries(values)) {
        require(root.inputs?.includes(name), 'Unsupported input ' + name + ' for ' + id);
        require(typeof value !== 'string' || value.trim(), 'Empty input ' + name);
    }
    if (root.defaultInputs) {
        const defaults = { ...root.defaultInputs };
        if (values.profile || values.application || values.scope) {
            for (const key of ['profile', 'application', 'scope']) delete defaults[key];
        }
        values = { ...defaults, ...values };
    }
    for (const name of root.required ?? []) require(values[name], 'Missing input ' + name);
    if (root.profile && !values.profile && !values.application && !values.scope) values = { ...values, profile: root.profile };
    const execution = resolveProfiles(environment, values, project);
    const targets = new Map();
    const source = root.source;
    const resources = new Set();
    const visiting = new Set();
    const primary = { execution, resources, completed: new Set() };
    function visit(name, contract = read(name), target = primary, path = '0', inherited = []) {
        if (contract !== root && contract.profile && contract.profile !== target.execution.profile.id) {
            if (contract.profile === execution.profile.id) target = primary;
            else {
                if (!targets.has(contract.profile)) {
                    const selected = resolveProfiles(environment, { profile: contract.profile }, project);
                    targets.set(contract.profile, { execution: selected, resources: new Set(), completed: new Set() });
                }
                target = targets.get(contract.profile);
            }
        }
        const { profile } = target.execution;
        const { completed, resources } = target;
        require(!visiting.has(name), 'Operation cycle at ' + name);
        visiting.add(name);
        if (contract.environment) require(contract.environment === profile.environment, name + ' requires ' + contract.environment);
        if (contract.application) require(contract.application === profile.application, name + ' requires ' + contract.application);
        if (contract.driver) require(contract.driver === profile.driver, name + ' requires the ' + contract.driver + ' driver');
        if (contract.drivers) require(contract.drivers.includes(profile.driver), name + ' is unavailable for ' + profile.id);
        if (contract !== root && contract.stepOnly && contract.source)
            require(contract.source === source, name + ' requires ' + contract.source);
        if (contract !== root && contract.nestedAfter)
            require(completed.has(contract.nestedAfter), name + ' requires a preceding ' + contract.nestedAfter + '.');
        if (contract !== root) {
            for (const input of contract.required ?? []) {
                if (contract.fromStep?.[input] && completed.has(contract.fromStep[input])) continue;
                require(values[input], 'Missing input ' + input + ' for ' + name);
            }
        }
        if (contract.after) require(completed.has(contract.after), name + ' requires a preceding ' + contract.after + '.');
        if (contract.before) require(!completed.has(contract.before), name + ' must precede ' + contract.before + '.');
        if (contract.action) {
            completed.add(contract.action);
            require(Object.hasOwn(project.actions, contract.action) && typeof project.actions[contract.action] === 'function',
                'Missing action ' + contract.action);
            const { components } = target.execution;
            if (components.length !== profile.members.length)
                require(contract.partial === true || (components.length === 1 && components[0] === contract.testComponent),
                    'Cannot isolate ' + components.join(', ') + ' for ' + name);
        }
        const needs = [...new Set([...inherited, ...contract.needs ?? []])];
        if (contract.action) for (const resource of needs) resources.add(resource);
        const children = [];
        const prior = contract.independent === true && new Map([primary, ...targets.values()].map(t => [t, new Set(t.completed)]));
        for (const child of contract.steps ?? []) {
            const item = read(child);
            if (item.optional && !values[item.optional]) continue;
            if (item.skipWhen?.some(key => values[key])) continue;
            children.push(visit(child, item, target, path + '.' + children.length, needs));
            if (contract.independent === true) {
                for (const t of [primary, ...targets.values()]) t.completed = new Set(prior.get(t));
            }
        }
        visiting.delete(name);
        require(contract.action || children.length, 'Empty operation ' + name);
        return { ...contract, id: name, path, profile: profile.id, needs, children };
    }
    const tree = visit(id, root);
    return { tree, resources, execution, values, source, targets };
}
