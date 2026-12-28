import { readFileSync } from 'node:fs';

const defaults = JSON.parse(readFileSync(new URL('naming.json', import.meta.url)));
export function naming(overrides = {}) {
    return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key,
        typeof value === 'string' ? overrides[key] ?? value : { ...value, ...overrides[key] }]));
}

export function format(pattern, fields) {
    return pattern.replace(/\{(\w+)\}/g, (_, key) => {
        const value = fields[key];
        return Array.isArray(value) ? value.filter(item => item.trim()).map(item => '- ' + item.trim()).join('\n') : value ?? '';
    });
}

export function render(name, fields, templates = {}) {
    if (!/^[a-z-]+$/.test(name)) throw new Error('Invalid template name');
    const template = templates[name] ?? readFileSync(new URL('templates/' + name + '.md', import.meta.url), 'utf8');
    return template.trim().split(/\n\n+/).map(section => {
        if (/^## .*\n/.test(section) && !format(section.slice(section.indexOf('\n')), fields).trim()) return '';
        return format(section, fields).trim();
    }).filter(section => section && section !== '#').join('\n\n');
}

export function commitText(fields, rules = {}) {
    if (typeof fields === 'string') return fields.trim();
    const subject = format(naming(rules.naming).commits.subject, fields);
    if (!subject.trim() || /[\r\n]/.test(subject)) throw new Error('Invalid commit subject.');
    return render('commit', { ...fields, subject }, rules.templates);
}

export function squashText(fields, rules = {}) {
    return typeof fields === 'string' ? fields : render('squash', fields, rules.templates);
}

export function releasePR(versions, notes, rules = {}) {
    const title = format(naming(rules.naming).pullRequests.release, versions).trim();
    const releaseNotes = typeof notes === 'string' ? notes.trim() : render('release-notes', notes, rules.templates);
    const changes = typeof notes === 'object' && notes.changes ? format('{changes}', notes).trim() : '';
    if (!releaseNotes && !changes) throw new Error('Missing release notes.');
    const body = render('pull-request', { summary: title, changes, releaseNotes }, rules.templates);
    return { title, body };
}
