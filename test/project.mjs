// Memory-only project. No external tools or services.
import { Blocked } from '../src/pdp.mjs';

export function fixture() {
    let saved;
    const calls = [];
    const contracts = {
        'check/lab': { environment: 'lab', inputs: ['extra', 'scope', 'profile', 'application', 'component'],
            steps: ['pin', 'compile', 'basic', 'extra', 'ship'] },
        pin: { action: 'pin' },
        compile: { action: 'compile' },
        basic: { action: 'check', suite: 'basic' },
        extra: { action: 'check', suite: 'extra', optional: 'extra', needs: ['special'] },
        ship: { action: 'ship', after: 'compile' },
    };
    return {
        general: { 'default-lab': 'a' }, environments: { lab: {} },
        applications: { app: { components: ['front', 'back'] }, other: { components: ['other'] } },
        profiles: { a: { environment: 'lab', application: 'app' }, b: { environment: 'lab', application: 'other' } },
        aliases: { go: { args: ['check', 'lab'], description: 'Check the lab candidate' } },
        options: { extra: { type: 'boolean' } },
        contracts, read: id => contracts[id], calls,
        resolve(block, step) {
            if (step.needs?.length) throw new Blocked('Missing resource ' + step.needs[0]);
        },
        actions: {
            pin() { calls.push('pin'); return { candidate: 'R' }; },
            compile({ candidate }) { calls.push('compile'); return { revision: candidate, artifact: 'A' }; },
            check({ candidate }, id, step) {
                calls.push(id);
                return { revision: candidate, suite: step.suite, passed: 1 };
            },
            ship({ candidate, outputs }) {
                calls.push('ship');
                return { revision: candidate, artifact: outputs.get('0.1').artifact };
            },
        },
        confirmed(action, output, candidate, request, step) {
            if (action === 'pin') return output.candidate === 'R';
            if (output.revision !== candidate || !candidate) return false;
            if (action === 'check') return output.suite === step.suite && output.passed > 0 && !output.failed;
            return output.artifact === 'A';
        },
        checkpoint: {
            load: () => structuredClone(saved),
            save: state => { saved = state; },
            applicable: state => state.steps['0.0']?.output?.candidate === 'R',
        },
    };
}

export default fixture();
