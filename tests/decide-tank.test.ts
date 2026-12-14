import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMPTY_BOOK, type AgentBook } from '../src/agents';
import { decideTank, roleForName, sessionName } from '../src/decide-tank';
import { applyChanges, type KelpiWorld, type WorldPane } from '../src/kelpi-world';
import { DEFAULT_PATTERNS, matchersFor } from '../src/role-patterns';
import { FALLBACK_CHORDS } from '../src/shortcuts';
import type { TankSession, TankState } from '../src/tank-state';
import {
    paneIdByLabel,
    recordedEvents,
    replayTank,
    workspaceIdByName,
    worldAt,
} from './support/recorded-run';

// Recorded sessions are found by pane id, never by display name: from sequence 318 the `fish`
// pane has no title, so its name falls back to its label.
function session(tank: TankState, label: string): TankSession | undefined {
    const paneId = paneIdByLabel(label);
    return tank.sessions.find((candidate) => candidate.paneId === paneId);
}

function livePane(
    id: string,
    workspaceId: string,
    name: string,
    overrides: Partial<WorldPane> = {},
): WorldPane {
    return {
        id,
        workspaceId,
        label: null,
        title: '✳ ' + name,
        status: 'waitingForInput',
        agentKind: 'claude',
        agentSessionId: 'session-' + id,
        agentStartedAt: null,
        ...overrides,
    };
}

function handBuilt(panes: WorldPane[]): KelpiWorld {
    return {
        workspaces: [
            { id: 'A', name: 'A', color: 'green', muted: false },
            { id: 'B', name: 'B', color: 'blue', muted: false },
        ],
        panes,
        topLevelOrder: [],
        groups: {},
        activity: {},
    };
}

describe('roles from session names', () => {
    it('roleForName gives day, conductor, rail and fish', () => {
        expect(roleForName('wed-14-10-2026')).toBe('day');
        expect(roleForName('conducting-kelp-tank')).toBe('conductor');
        expect(roleForName('kelp-conductor')).toBe('conductor');
        expect(roleForName('rail-a')).toBe('rail');
        expect(roleForName('rail-b')).toBe('rail');
        expect(roleForName('wednesday-notes')).toBe('fish');
        expect(roleForName('kelp-tank')).toBe('fish');
    });

    it('a batch-prefixed rail is a rail', () => {
        // Batch-prefixed rail names in the shape a live batch produced, Kelp Tank's own, and a slug containing "conduct".
        // Compared as one object, so every misread name shows in the diff, not just the first.
        const names = [
            'lh-deps-1013-rail-a',
            'lh-deps-1013-rail-b',
            'lh-deps-1013-rail-c',
            'lh-deps-1013-rail-d',
            'kelp-tank-rail-d',
            'conduct-tools-rail-a',
            'rail-a',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual(
            Object.fromEntries(names.map((n) => [n, 'rail'])),
        );
    });

    it('a handover rail with a trailing number is a rail', () => {
        // A conductor hands a rail that ran out of context to a fresh session named rail-<x>2, 3 and so on.
        const names = ['rail-r2', 'rail-a3', 'lh-deps-1013-rail-r2', 'lh-deps-1013-rail-b12'];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual(
            Object.fromEntries(names.map((n) => [n, 'rail'])),
        );
    });

    it('a rail relaunched with a numeric suffix is still a rail (issue #28)', () => {
        // A conductor relaunches a rail with -<n> after its letter. Names in the shape a live batch produced.
        const names = [
            'lantern-v2-rail-a',
            'qa-rail-b',
            'pebble-deps-1013-rail-r2',
            'lantern-v2-rail-a-2',
            'lantern-v2-rail-c1-2',
            'lantern-v2-rail-d1-4',
            'lantern-v2-rail-e-2',
            'rail-e-12',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual(
            Object.fromEntries(names.map((n) => [n, 'rail'])),
        );
    });

    it('a rail with a two-letter name is a rail, with the same suffixes', () => {
        // A long batch runs past rail z to aa, ab and so on. Names in the shape a live batch produced.
        const names = [
            'lantern-v3-rail-ac',
            'lantern-v3-rail-ad',
            'lantern-v3-rail-ae',
            'lantern-v3-rail-af',
            'rail-ac',
            'rail-ab2',
            'rail-ab-2',
            'lantern-v3-rail-ab2-3',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual(
            Object.fromEntries(names.map((n) => [n, 'rail'])),
        );
    });

    it('three letters, or two letters after another word, are not a rail', () => {
        const names = ['rail-abc', 'lantern-rail-fix', 'guardrail-ab', 'trail-ab', 'rail-ab-notes'];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual(
            Object.fromEntries(names.map((n) => [n, 'fish'])),
        );
    });

    it('a relaunch suffix does not make a non-rail a rail', () => {
        const names = [
            'guardrail-a-2',
            'guardrail-ab-2',
            'rail-abc-2',
            'rail-2-2',
            'rail-a-notes-2',
            'rail-a-2b',
            'rail-a-',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual(
            Object.fromEntries(names.map((n) => [n, 'fish'])),
        );
    });

    it('a trailing number does not make a non-rail a rail', () => {
        const names = [
            'guardrail-a2',
            'guardrail-r2',
            'guardrail-ab2',
            'rail-abc2',
            'rail-2',
            'rail-r2-notes',
            'trail-b2',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual(
            Object.fromEntries(names.map((n) => [n, 'fish'])),
        );
    });

    it('a name with rail elsewhere is not a rail', () => {
        const names = [
            'guardrail-tuning',
            'guard-rail-tuning',
            'guardrail-a',
            'rail-a-notes',
            'trail-b',
            'conducting-lighthouse',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual({
            'guardrail-tuning': 'fish',
            'guard-rail-tuning': 'fish',
            'guardrail-a': 'fish',
            'rail-a-notes': 'fish',
            'trail-b': 'fish',
            'conducting-lighthouse': 'conductor',
        });
    });

    it('a day-like prefix such as wednesday-notes is a fish', () => {
        expect(roleForName('wednesday-notes')).toBe('fish');
        expect(roleForName('wed-14-10-2026')).toBe('day');
    });

    it('a work word in the name picks the work kind', () => {
        const names = [
            'brainstorming-lantern',
            'Brainstorming-Lantern',
            'building-lantern-6a',
            'lantern-building-tools',
            'researching-pebble-api',
            'reviewing-driftwood-pr',
            'auditing-pebble-sync',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual({
            'brainstorming-lantern': 'brainstorming',
            'Brainstorming-Lantern': 'brainstorming',
            'building-lantern-6a': 'building',
            'lantern-building-tools': 'building',
            'researching-pebble-api': 'researching',
            'reviewing-driftwood-pr': 'reviewing',
            'auditing-pebble-sync': 'reviewing',
        });
    });

    it('only a whole work word counts', () => {
        const names = [
            'rebuilding-notes',
            'buildings-map',
            'brainstorm-ideas',
            'kelp-review',
            'research',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual({
            'rebuilding-notes': 'fish',
            'buildings-map': 'fish',
            'brainstorm-ideas': 'fish',
            'kelp-review': 'fish',
            research: 'fish',
        });
    });

    it('day, rail and conductor names win over a work word', () => {
        const names = [
            'building-tools-rail-a',
            'reviewing-batch-rail-b2',
            'conducting-building-lantern',
            'researching-conductor-notes',
        ];
        expect(Object.fromEntries(names.map((n) => [n, roleForName(n)]))).toEqual({
            'building-tools-rail-a': 'rail',
            'reviewing-batch-rail-b2': 'rail',
            'conducting-building-lantern': 'conductor',
            'researching-conductor-notes': 'conductor',
        });
    });

    it('decideTank uses the name patterns people set (issue #3)', () => {
        const world = handBuilt([
            livePane('lead', 'A', 'lead-pebble', { status: 'running' }),
            livePane('w3', 'A', 'pebble-worker-3'),
            livePane('old', 'A', 'pebble-rail-a'),
        ]);
        const roles = matchersFor({
            ...DEFAULT_PATTERNS,
            conductor: '^lead-',
            rail: '-worker-\\d+$',
        });
        const tank = decideTank(world, null, FALLBACK_CHORDS, new Set(), null, roles);
        expect(
            Object.fromEntries(tank.sessions.map((s) => [s.paneId, [s.role, s.relaysTo]])),
        ).toEqual({
            lead: ['conductor', null],
            w3: ['rail', 'lead'],
            old: ['fish', null],
        });
    });

    it("sessionName strips Kelpi's status prefix", () => {
        expect(sessionName('✳ wed-14-10-2026')).toBe('wed-14-10-2026');
        expect(sessionName('◐ rail-a')).toBe('rail-a');
        expect(sessionName('kelp-tank')).toBe('kelp-tank');
    });
});

describe('the decider over the recorded run', () => {
    it("the recorded run's sessions get their roles from their titles", () => {
        const tank = replayTank(183);
        const expected: [string, string, string][] = [
            ['day', 'day', 'wed-14-10-2026'],
            ['conductor', 'conductor', 'conducting-kelp-tank'],
            ['rail-a', 'rail', 'rail-a'],
            ['focus-target', 'fish', 'focus-target'],
            ['fish', 'fish', 'kelp-tank'],
        ];
        for (const [label, role, displayName] of expected) {
            expect(session(tank, label), label).toMatchObject({ role, displayName });
        }
    });

    it('a session with no title yet takes its pane label', () => {
        expect(session(replayTank(177), 'fish')).toMatchObject({
            displayName: 'fish',
            role: 'fish',
        });
    });

    it('panes with no agent are never fish', () => {
        const noAgent = new Set([
            paneIdByLabel('shell'),
            paneIdByLabel('Kelp Tank'),
            'F6B579C0-E355-4F9F-BFB2-2ADF42946619', // the Default workspace's unlabelled shell
            'AB7A76B0-C0FD-491C-9F7B-FE6553E6152C', // the probe's plugin pane, added at sequence 265
        ]);
        for (const event of recordedEvents) {
            const paneIds = replayTank(event.sequence).sessions.map((s) => s.paneId);
            expect(
                paneIds.filter((paneId) => noAgent.has(paneId)),
                `at ${event.sequence}`,
            ).toEqual([]);
        }
    });

    it('a workspace gets a ledge only while it has a live fish', () => {
        const kelp = workspaceIdByName('Kelp');
        const ops = workspaceIdByName('Ops');
        expect(replayTank(183).workspaces.map((w) => w.id)).toEqual([kelp, ops]);
        expect(replayTank(319).workspaces.map((w) => w.id)).toEqual([kelp]);
    });

    it("each ledge carries its workspace's colour", () => {
        const colours = Object.fromEntries(
            replayTank(183).workspaces.map((w) => [w.name, w.color]),
        );
        expect(colours).toEqual({ Kelp: 'green', Ops: 'purple' });
    });

    it('Kelpi statuses become working, wantsYou and idle', () => {
        expect(session(replayTank(183), 'day')?.state).toBe('idle');
        expect(session(replayTank(192), 'day')?.state).toBe('working');
        expect(session(replayTank(241), 'day')?.state).toBe('wantsYou');
        expect(session(replayTank(272), 'day')?.state).toBe('idle');
    });

    it('a session whose id cleared is closed', () => {
        expect(session(replayTank(318), 'fish')?.state).toBe('wantsYou');
        expect(session(replayTank(319), 'fish')?.state).toBe('closed');
    });

    it('an ended session stays closed while its pane is open, and goes when the pane closes', () => {
        // The fish pane's session ended at 319 and its pane closed at 328. It was already
        // reported closed, so the pane closing has nothing new to report.
        expect(session(replayTank(327), 'fish')?.state).toBe('closed');
        expect(session(replayTank(328), 'fish')).toBeUndefined();
    });

    it('a waiting rail relays to a live conductor in its workspace', () => {
        const tank = replayTank(253);
        expect(session(tank, 'rail-a')).toMatchObject({
            state: 'wantsYou',
            relaysTo: paneIdByLabel('conductor'),
        });
        expect(session(tank, 'day')?.relaysTo).toBeNull();
    });

    it('each ledge carries its shortcut', () => {
        const byName = (tank: TankState) =>
            Object.fromEntries(tank.workspaces.map((w) => [w.name, w.shortcut]));
        expect(byName(replayTank(183))).toEqual({ Kelp: '⌘2', Ops: '⌘3' });
        const chords = ['⌃1', null, '⌃3', null, null, null, null, null, null];
        expect(byName(decideTank(worldAt(183), null, chords))).toEqual({ Kelp: null, Ops: '⌃3' });
    });

    it("a muted workspace's waiting fish still wants Dita", () => {
        const tank = replayTank(253);
        expect(tank.workspaces.find((w) => w.name === 'Ops')?.muted).toBe(true);
        expect(tank.workspaces.find((w) => w.name === 'Kelp')?.muted).toBe(false);
        expect(session(tank, 'fish')).toMatchObject({ state: 'wantsYou', relaysTo: null });
    });
});

describe('the decider on hand-built worlds', () => {
    it('a live fish whose pane closes is reported closed once, then dropped', () => {
        const previous = decideTank(handBuilt([livePane('p1', 'A', 'kelp-tank')]), null);
        expect(previous.sessions[0].state).toBe('wantsYou');
        const next = decideTank(handBuilt([]), previous);
        expect(next.sessions).toMatchObject([{ paneId: 'p1', state: 'closed', relaysTo: null }]);
        expect(next.workspaces).toEqual([]);
        expect(decideTank(handBuilt([]), next).sessions).toEqual([]);
    });

    it('a session with no title or label takes its agent kind as its name', () => {
        const tank = decideTank(
            handBuilt([livePane('p', 'A', 'x', { title: null, agentKind: 'codex' })]),
            null,
        );
        expect(tank.sessions[0]).toMatchObject({ displayName: 'codex', role: 'fish' });
    });

    it('a waiting prefixed rail relays to its conductor', () => {
        const tank = decideTank(
            handBuilt([
                livePane('c', 'A', 'conducting-lighthouse', { status: 'running' }),
                livePane('r', 'A', 'lh-deps-1013-rail-a'),
            ]),
            null,
        );
        expect(tank.sessions.find((s) => s.paneId === 'r')).toMatchObject({
            role: 'rail',
            state: 'wantsYou',
            relaysTo: 'c',
        });
    });

    it('a waiting handover rail relays to its conductor', () => {
        const tank = decideTank(
            handBuilt([
                livePane('c', 'A', 'conducting-harbour', { status: 'running' }),
                livePane('r', 'A', 'lh-deps-1013-rail-r2'),
            ]),
            null,
        );
        expect(tank.sessions.find((s) => s.paneId === 'r')).toMatchObject({
            role: 'rail',
            state: 'wantsYou',
            relaysTo: 'c',
        });
    });

    it('a waiting rail with no conductor in its workspace relays to nobody', () => {
        const tank = decideTank(handBuilt([livePane('r', 'A', 'rail-b')]), null);
        expect(tank.sessions).toMatchObject([{ role: 'rail', state: 'wantsYou', relaysTo: null }]);
    });

    it('a waiting rail whose conductor closed relays to nobody', () => {
        const tank = decideTank(
            handBuilt([
                livePane('c', 'A', 'conducting-x', { agentSessionId: null }),
                livePane('r', 'A', 'rail-a'),
            ]),
            null,
        );
        expect(tank.sessions.find((s) => s.paneId === 'c')?.state).toBe('closed');
        expect(tank.sessions.find((s) => s.paneId === 'r')?.relaysTo).toBeNull();
    });

    it('a conductor in another workspace does not take the relay', () => {
        const tank = decideTank(
            handBuilt([livePane('c', 'B', 'conducting-x'), livePane('r', 'A', 'rail-a')]),
            null,
        );
        expect(tank.sessions.find((s) => s.paneId === 'r')?.relaysTo).toBeNull();
    });

    it('a working rail relays to nobody', () => {
        const tank = decideTank(
            handBuilt([
                livePane('c', 'A', 'conducting-x'),
                livePane('r', 'A', 'rail-a', { status: 'running' }),
            ]),
            null,
        );
        expect(tank.sessions.find((s) => s.paneId === 'r')).toMatchObject({
            state: 'working',
            relaysTo: null,
        });
    });

    it("ledges follow Kelpi's sidebar order, not the snapshot's", () => {
        const world: KelpiWorld = {
            ...handBuilt([livePane('a', 'A', 'kelp-tank'), livePane('b', 'B', 'other')]),
            topLevelOrder: [{ kind: 'group', id: 'G' }],
            groups: { G: { childOrder: ['B', 'A'], isCollapsed: false } },
        };
        expect(decideTank(world, null).workspaces.map((w) => w.id)).toEqual(['B', 'A']);
    });

    it('the decider never imports the scene', () => {
        for (const file of ['src/decide-tank.ts', 'src/kelpi-world.ts']) {
            const source = readFileSync(file, 'utf8');
            expect(source, file).not.toContain("from 'three'");
            expect(source, file).not.toMatch(/import[^;]*'three'/);
            expect(source, file).not.toContain('/ui/');
        }
    });
});

describe('the decider and quiet panes', () => {
    it('a quiet waiting fish shows update', () => {
        const world = handBuilt([livePane('p1', 'A', 'kelp-tank')]);
        const tank = decideTank(world, null, undefined, new Set(['p1']));
        expect(tank.sessions[0].state).toBe('update');
        expect(decideTank(world, null).sessions[0].state).toBe('wantsYou');
    });

    it('a quiet waiting rail still relays to its conductor', () => {
        const tank = decideTank(
            handBuilt([
                livePane('c', 'A', 'conducting-lighthouse', { status: 'running' }),
                livePane('r', 'A', 'lh-deps-1013-rail-a'),
            ]),
            null,
            undefined,
            new Set(['r']),
        );
        expect(tank.sessions.find((s) => s.paneId === 'r')).toMatchObject({
            role: 'rail',
            state: 'wantsYou',
            relaysTo: 'c',
        });
    });

    it('a quiet pane that is running again is working, and an idle one is idle', () => {
        const running = decideTank(
            handBuilt([livePane('p1', 'A', 'kelp-tank', { status: 'running' })]),
            null,
            undefined,
            new Set(['p1']),
        );
        expect(running.sessions[0].state).toBe('working');
        const idle = decideTank(
            handBuilt([livePane('p1', 'A', 'kelp-tank', { status: 'idle' })]),
            null,
            undefined,
            new Set(['p1']),
        );
        expect(idle.sessions[0].state).toBe('idle');
    });

    it('a closed quiet session is closed', () => {
        const tank = decideTank(
            handBuilt([livePane('p1', 'A', 'kelp-tank', { agentSessionId: null })]),
            null,
            undefined,
            new Set(['p1']),
        );
        expect(tank.sessions[0].state).toBe('closed');
    });
});

describe('baby fish', () => {
    const NOW = 1_760_000_000_000;
    const NONE = new Set<string>();
    /** A book holding `agents` (id: started this many ms ago) for pane `p1`, session `session-p1`. */
    function book(agents: Record<string, number>, sessionId = 'session-p1'): AgentBook {
        return {
            revision: 1,
            panes: {
                p1: {
                    sessionId,
                    agents: Object.fromEntries(
                        Object.entries(agents).map(([id, ago]) => [
                            id,
                            { startedAt: NOW - ago, lastSeen: NOW - ago },
                        ]),
                    ),
                },
            },
        };
    }
    const world = handBuilt([livePane('p1', 'A', 'kelp-tank'), livePane('p2', 'A', 'other')]);

    it('without the hook every session has no baby fish', () => {
        expect(decideTank(world, null).sessions.map((s) => s.babies)).toEqual([[], []]);
        const empty = decideTank(world, null, FALLBACK_CHORDS, NONE, {
            book: EMPTY_BOOK,
            now: NOW,
        });
        expect(empty.sessions.map((s) => s.babies)).toEqual([[], []]);
    });

    it("a session's baby fish are its pane's live agents, oldest first", () => {
        const tank = decideTank(world, null, FALLBACK_CHORDS, NONE, {
            book: book({ young: 1000, old: 5000 }),
            now: NOW,
        });
        expect(tank.sessions.map((s) => [s.paneId, s.babies.map((b) => b.id)])).toEqual([
            ['p1', ['old', 'young']],
            ['p2', []],
        ]);
    });

    it("another session's agents in the same pane are not its baby fish", () => {
        const tank = decideTank(world, null, FALLBACK_CHORDS, NONE, {
            book: book({ a1: 0 }, 'an-ended-session'),
            now: NOW,
        });
        expect(tank.sessions.map((s) => s.babies)).toEqual([[], []]);
    });

    it('a session that ends takes all its baby fish', () => {
        const babies = { book: book({ a1: 0 }), now: NOW };
        const before = decideTank(world, null, FALLBACK_CHORDS, NONE, babies);
        expect(before.sessions[0].babies).toEqual([{ id: 'a1', activity: null }]);
        // Its Claude session ended: Kelpi cleared the session id and kept the pane.
        const ended = handBuilt([
            livePane('p1', 'A', 'kelp-tank', { agentSessionId: null }),
            livePane('p2', 'A', 'other'),
        ]);
        const after = decideTank(ended, before, FALLBACK_CHORDS, NONE, babies);
        expect(after.sessions[0]).toMatchObject({ state: 'closed', babies: [] });
        // Its pane closed: the session is reported closed once, from the previous decision.
        const closed = decideTank(
            handBuilt([livePane('p2', 'A', 'other')]),
            before,
            FALLBACK_CHORDS,
            NONE,
            babies,
        );
        expect(closed.sessions.find((s) => s.paneId === 'p1')).toMatchObject({
            state: 'closed',
            babies: [],
        });
    });
});

describe('activity, doze and turn start', () => {
    const tracked = (
        paneId: string,
        tools: string[],
        dozing = false,
        sessionId = 'session-' + paneId,
    ) => ({ [paneId]: { sessionId, tools, dozing, agents: {} } });
    const decided = (
        panes: WorldPane[],
        activity: KelpiWorld['activity'],
        quiet: ReadonlySet<string> = new Set(),
    ) => decideTank({ ...handBuilt(panes), activity }, null, FALLBACK_CHORDS, quiet).sessions;

    it('a working session shows the group of its newest running tool', () => {
        const [s] = decided(
            [livePane('P1', 'A', 'harbour-fish', { status: 'running' })],
            tracked('P1', ['Read', 'Bash']),
        );
        expect(s.activity).toBe('command');
    });

    it('overlapping tools show the most recent one still running', () => {
        const [s] = decided(
            [livePane('P1', 'A', 'harbour-fish', { status: 'running' })],
            tracked('P1', ['Bash', 'Read']),
        );
        expect(s.activity).toBe('read');
    });

    it('a newest tool with no group shows plain working', () => {
        const [s] = decided(
            [livePane('P1', 'A', 'harbour-fish', { status: 'running' })],
            tracked('P1', ['Read', 'mcp__x__y']),
        );
        expect(s.state).toBe('working');
        expect(s.activity).toBeNull();
    });

    it('a working session with no running tool has no activity', () => {
        const [s] = decided([livePane('P1', 'A', 'harbour-fish', { status: 'running' })], {});
        expect(s.activity).toBeNull();
    });

    it('a session that is not working has no activity, even with a tool still running', () => {
        const [s] = decided([livePane('P1', 'A', 'harbour-fish')], tracked('P1', ['Edit']));
        expect(s.state).toBe('wantsYou');
        expect(s.activity).toBeNull();
    });

    it("tools recorded under an older session id are not the session's", () => {
        const [s] = decided(
            [livePane('P1', 'A', 'harbour-fish', { status: 'running' })],
            tracked('P1', ['Read'], false, 'session-old'),
        );
        expect(s.activity).toBeNull();
    });

    it('a wants-you session dozes when its pane dozes, and an update session too', () => {
        const panes = [livePane('P1', 'A', 'harbour-fish'), livePane('P2', 'A', 'lagoon-fish')];
        const sessions = decided(
            panes,
            { ...tracked('P1', [], true), ...tracked('P2', [], true) },
            new Set(['P2']),
        );
        expect(sessions.map((s) => [s.state, s.dozing])).toEqual([
            ['wantsYou', true],
            ['update', true],
        ]);
    });

    it('a waiting session whose pane is not dozing is awake', () => {
        const [s] = decided([livePane('P1', 'A', 'harbour-fish')], tracked('P1', []));
        expect(s.dozing).toBe(false);
    });

    it('a working or idle session never dozes', () => {
        const sessions = decided(
            [
                livePane('P1', 'A', 'harbour-fish', { status: 'running' }),
                livePane('P2', 'A', 'lagoon-fish', { status: 'idle' }),
            ],
            { ...tracked('P1', [], true), ...tracked('P2', [], true) },
        );
        expect(sessions.map((s) => s.dozing)).toEqual([false, false]);
    });

    it("a doze recorded under an older session id is not the session's", () => {
        const [s] = decided(
            [livePane('P1', 'A', 'harbour-fish')],
            tracked('P1', [], true, 'session-old'),
        );
        expect(s.dozing).toBe(false);
    });

    it('a working rail shows the group of its newest running tool', () => {
        const [s] = decided(
            [livePane('P1', 'A', 'rail-a', { status: 'running' })],
            tracked('P1', ['Read']),
        );
        expect(s.role).toBe('rail');
        expect(s.activity).toBe('read');
    });

    it('a waiting rail shows no activity, even with a tool still running', () => {
        const [s] = decided([livePane('P1', 'A', 'rail-a')], tracked('P1', ['Read']));
        expect(s).toMatchObject({ role: 'rail', state: 'wantsYou', activity: null });
    });

    it('a working rail whose newest tool has no group shows no prop', () => {
        const [s] = decided(
            [livePane('P1', 'A', 'rail-a', { status: 'running' })],
            tracked('P1', ['Read', 'mcp__x__y']),
        );
        expect(s).toMatchObject({ role: 'rail', activity: null });
    });

    it('a waiting rail never dozes', () => {
        const [s] = decided([livePane('P1', 'A', 'rail-a')], tracked('P1', [], true));
        expect(s.dozing).toBe(false);
    });

    it('a working session carries its turn start, and a waiting one carries null', () => {
        const sessions = decided(
            [
                livePane('P1', 'A', 'harbour-fish', { status: 'running', agentStartedAt: 5_000 }),
                livePane('P2', 'A', 'lagoon-fish', { agentStartedAt: 5_000 }),
            ],
            {},
        );
        expect(sessions.map((s) => s.workingSince)).toEqual([5_000, null]);
    });

    it('a session that closes drops its activity, doze and turn start', () => {
        const panes = [
            livePane('P1', 'A', 'harbour-fish', { status: 'running', agentStartedAt: 5_000 }),
        ];
        const before = decideTank({ ...handBuilt(panes), activity: tracked('P1', ['Read']) }, null);
        expect(before.sessions[0].activity).toBe('read');
        const after = decideTank(handBuilt([]), before);
        expect(after.sessions[0]).toMatchObject({
            state: 'closed',
            activity: null,
            dozing: false,
            workingSince: null,
        });
    });

    it('the recorded run without the hook shows no activity and no doze, and real turn starts', () => {
        let world = worldAt(-1);
        const states = [decideTank(world, null)];
        for (const event of recordedEvents) {
            if (event.name !== 'state.changed') continue;
            world = applyChanges(world, event.data as unknown[]);
            states.push(decideTank(world, states.at(-1)!));
        }
        const all = states.flatMap((state) => state.sessions);
        expect(all.every((s) => s.activity === null && s.dozing === false)).toBe(true);
        const working = all.filter((s) => s.state === 'working');
        expect(working.length).toBeGreaterThan(0);
        expect(working.every((s) => typeof s.workingSince === 'number')).toBe(true);
        expect(all.filter((s) => s.state !== 'working').every((s) => s.workingSince === null)).toBe(
            true,
        );
    });
});

describe('a conductor watching its rails', () => {
    const asleep = (...paneIds: string[]): KelpiWorld['activity'] =>
        Object.fromEntries(
            paneIds.map((id) => [
                id,
                { sessionId: 'session-' + id, tools: [], dozing: true, agents: {} },
            ]),
        );
    const conductor = livePane('C', 'A', 'conducting-demo');
    const rail = (id: string, overrides: Partial<WorldPane> = {}) =>
        livePane(id, 'A', 'demo-rail-' + id.toLowerCase(), overrides);
    const decide = (
        panes: WorldPane[],
        quiet: ReadonlySet<string> = new Set(),
        previous: TankState | null = null,
    ) =>
        decideTank(
            { ...handBuilt(panes), activity: asleep('C', 'F', 'D') },
            previous,
            FALLBACK_CHORDS,
            quiet,
        );
    const conductorOf = (tank: TankState) => tank.sessions.find((s) => s.paneId === 'C')!;

    it('a dozing conductor stays awake while a rail in its workspace is working', () => {
        const tank = decide([conductor, rail('P2', { status: 'running' })]);
        expect(conductorOf(tank)).toMatchObject({ role: 'conductor', dozing: false });
    });

    it('the conductor dozes again once its last working rail stops, with no new idle_prompt', () => {
        const steps = [
            [rail('P2', { status: 'running' }), rail('P3', { status: 'running' })],
            [rail('P2'), rail('P3', { status: 'running' })],
            [rail('P2'), rail('P3', { agentSessionId: null })],
        ];
        let previous: TankState | null = null;
        const dozing = steps.map((rails) => {
            previous = decide([conductor, ...rails], new Set(), previous);
            return conductorOf(previous).dozing;
        });
        expect(dozing).toEqual([false, false, true]);
    });

    describe('a dozing conductor sleeps when no rail in its workspace is working', () => {
        it.each([
            ['no rail', [] as WorldPane[]],
            ['a waiting rail', [rail('P2')]],
            ['an idle rail', [rail('P2', { status: 'idle' })]],
            ['a closed rail', [rail('P2', { agentSessionId: null })]],
        ])('with %s', (_, rails) => {
            expect(conductorOf(decide([conductor, ...rails])).dozing).toBe(true);
        });

        it('with a rail whose pane has gone', () => {
            const before = decide([conductor, rail('P2', { status: 'running' })]);
            expect(conductorOf(before).dozing).toBe(false);
            expect(conductorOf(decide([conductor], new Set(), before)).dozing).toBe(true);
        });
    });

    it('a working rail in another workspace never keeps a conductor awake', () => {
        const elsewhere = livePane('P2', 'B', 'demo-rail-a', { status: 'running' });
        expect(conductorOf(decide([conductor, elsewhere])).dozing).toBe(true);
    });

    it('a fish and a day session beside a working rail still doze', () => {
        const tank = decide([
            livePane('F', 'A', 'harbour-fish'),
            livePane('D', 'A', 'fri-16-10-2026'),
            rail('P2', { status: 'running' }),
        ]);
        expect(tank.sessions.map((s) => [s.role, s.dozing])).toEqual([
            ['fish', true],
            ['day', true],
            ['rail', false],
        ]);
    });

    it('a watched conductor keeps its state, glow and relay; only dozing differs', () => {
        for (const quiet of [new Set<string>(), new Set(['C'])]) {
            const watched = conductorOf(
                decide([conductor, rail('P2', { status: 'running' })], quiet),
            );
            const alone = conductorOf(decide([conductor, rail('P2')], quiet));
            expect(watched.state).toBe(quiet.size === 0 ? 'wantsYou' : 'update');
            expect({ ...watched, dozing: null }).toEqual({ ...alone, dozing: null });
            expect([watched.dozing, alone.dozing]).toEqual([false, true]);
        }
    });
});

describe("a baby fish's prop", () => {
    const NOW = 1_760_000_000_000;
    const book: AgentBook = {
        revision: 1,
        panes: {
            P1: {
                sessionId: 'session-P1',
                agents: {
                    a1: { startedAt: NOW - 2000, lastSeen: NOW },
                    a2: { startedAt: NOW - 1000, lastSeen: NOW },
                },
            },
        },
    };
    const babiesOf = (
        status: WorldPane['status'],
        tools: string[],
        agents: Record<string, string[]>,
    ) => {
        const world = {
            ...handBuilt([livePane('P1', 'A', 'harbour-fish', { status })]),
            activity: { P1: { sessionId: 'session-P1', tools, dozing: false, agents } },
        };
        return decideTank(world, null, FALLBACK_CHORDS, new Set(), { book, now: NOW }).sessions[0];
    };

    it("a baby fish shows its own agent's newest tool, even while its parent waits", () => {
        const s = babiesOf('waitingForInput', [], { a1: ['Read', 'Bash'] });
        expect(s.state).toBe('wantsYou');
        expect(s.babies).toEqual([
            { id: 'a1', activity: 'command' },
            { id: 'a2', activity: null },
        ]);
    });

    it("a subagent's tool never shows on its parent, and the parent's never on a baby", () => {
        const busy = babiesOf('running', ['Agent'], { a1: ['Read'] });
        expect(busy.activity).toBe('agent');
        expect(busy.babies[0]).toEqual({ id: 'a1', activity: 'read' });
        const parentOnly = babiesOf('running', ['Bash'], {});
        expect(parentOnly.activity).toBe('command');
        expect(parentOnly.babies).toEqual([
            { id: 'a1', activity: null },
            { id: 'a2', activity: null },
        ]);
    });

    it("a baby's newest tool with no group shows no prop", () => {
        const s = babiesOf('running', [], { a1: ['Read', 'mcp__x__y'] });
        expect(s.babies[0]).toEqual({ id: 'a1', activity: null });
    });
});
