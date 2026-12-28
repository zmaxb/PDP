export function require(condition, message) {
    if (!condition) throw new Error(message);
}

function resolveProfile(id, environment, requested, { profiles, applications }) {
    const entry = Object.hasOwn(profiles, id) && profiles[id];
    require(entry, 'Unknown profile for ' + environment + ' (' + id + ').');
    require(entry.environment, 'Missing profiles.' + id + '.environment');
    require(entry.environment === environment, 'Unknown profile for ' + environment + ' (' + id + ').');
    const { application } = entry;
    require(application, 'Missing profiles.' + id + '.application');
    const app = Object.hasOwn(applications, application) && applications[application];
    require(app, 'Missing applications.' + application + ' for profiles.' + id + '.application');

    const members = app.components;
    require(members?.length, 'Missing applications.' + application + '.components');
    const selected = requested.length ? requested : members;
    require(new Set(selected).size === selected.length, 'Select distinct components.');
    require(selected.every(name => members.includes(name)), 'Component outside ' + id + ' (' + selected.join(', ') + ').');
    return { profile: { ...entry, id, members }, components: selected };
}

function selection(values, applications) {
    const { scope } = values;
    const requested = (values.component ?? []).flatMap(name => name.split(','));
    if (!scope || scope === 'all') return { requested };
    const names = scope.split(',');
    const known = Object.values(applications).flatMap(app => app.components);
    if (names.every(name => known.includes(name)) && !Object.hasOwn(applications, scope))
        return { requested: [...requested, ...names] };
    return { requested, target: scope };
}

function selectId(environment, values, target, { general = {}, profiles }) {
    const { profile, application } = values;
    const selectors = [profile, application, target].filter(value => value !== undefined);
    if (profile && (application || target)) {
        const name = application ?? target;
        require(!(application && target) && profiles[profile]?.application === name, 'Profile does not match application ' + name);
        return profile;
    }
    require(selectors.length <= 1, 'Choose one profile or application.');
    if (!selectors.length) {
        const key = 'default-' + environment;
        require(general[key], 'Missing default profile ' + key);
        return general[key];
    }
    if (profile || (target && Object.hasOwn(profiles, target))) return profile ?? target;
    const name = application ?? target;
    const matches = Object.entries(profiles).filter(([, entry]) =>
        !entry.explicit && entry.environment === environment && entry.application === name);
    require(matches.length, 'No profile for application ' + name + ' in ' + environment + '.');
    const fallback = general['default-' + environment];
    if (matches.some(([id]) => id === fallback)) return fallback;
    require(matches.length === 1, 'Choose a named profile for ' + name + ' in ' + environment + '.');
    return matches[0][0];
}

export function resolveProfiles(environment, values, project) {
    const { applications, environments } = project;
    require(Object.hasOwn(environments, environment), 'Unknown environment ' + environment);
    const { requested, target } = selection(values, applications);
    const id = selectId(environment, values, target, project);
    return resolveProfile(id, environment, requested, project);
}
