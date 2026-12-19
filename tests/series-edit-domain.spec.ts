import { describe, expect, it } from 'vitest';
import {
	carry,
	CELL_STATUS,
	editOf,
	factsIn,
	follow,
	foldText,
	keepName,
	leaveSource,
	LIMITS,
	nameHere,
	newerWord,
	openedFacts,
	openedWith,
	putBack,
	save,
	sign,
	sourceWord,
	statusCell,
	unmarked,
	type SeriesEdit,
	type SeriesFacts,
	type SeriesUndo,
	type Told
} from '$lib/library/series-edit';

/** Whose a series' facts are (doc/SERIES.md, "How a fact is kept"): the rules, with no database. */

const none = { title: null, names: null, description: null, status: null };
const unsaid = { title: null, description: null, status: null };
const facts = (over: Partial<SeriesFacts> = {}): SeriesFacts => ({
	title: 'The Salt Road',
	names: [],
	description: 'A road of salt.',
	status: 'ongoing',
	set: { ...none },
	source: { ...unsaid },
	seen: { ...unsaid },
	old: [],
	removed: [],
	...over
});
const was = openedWith;
const to = (k: SeriesFacts, f: Told, value: string) => ({ [f]: { was: was(k, f), to: value } });
const back = (k: SeriesFacts, f: Told) => ({ [f]: { was: was(k, f), source: true as const } });
const names = (k: SeriesFacts, add: string[], remove: string[] = []): SeriesEdit => ({
	names: { was: { names: k.names, set: k.set.names }, add, remove }
});
function saved(k: SeriesFacts, edit: SeriesEdit, now = 100) {
	const s = save(k, edit, 1, now);
	if (s.kind !== 'saved') throw new Error(`not saved: ${JSON.stringify(s)}`);
	return s;
}
const posted = (u: SeriesUndo) => JSON.parse(JSON.stringify(u)) as SeriesUndo;

describe('a status, as one of the four cells or none', () => {
	it('reads every word a source, a plugin, a ComicInfo or the seed has stored', () => {
		const cells = Object.fromEntries(
			[
				'ongoing',
				'Ongoing',
				'completed',
				'publishing finished',
				'hiatus',
				'on-hiatus',
				'On Hiatus',
				'ON_HIATUS',
				'cancelled',
				'canceled',
				'dropped',
				'licensed',
				'',
				'  ',
				'constructor',
				'something else'
			].map((s) => [s, statusCell(s)])
		);
		expect(cells).toEqual({
			ongoing: 'ongoing',
			Ongoing: 'ongoing',
			completed: 'finished',
			'publishing finished': 'finished',
			hiatus: 'hiatus',
			'on-hiatus': 'hiatus',
			'On Hiatus': 'hiatus',
			ON_HIATUS: 'hiatus',
			cancelled: 'cancelled',
			canceled: 'cancelled',
			dropped: 'cancelled',
			licensed: null,
			'': null,
			'  ': null,
			constructor: null,
			'something else': null
		});
	});

	it('stores a cell as a word it reads back', () => {
		for (const [cell, word] of Object.entries(CELL_STATUS)) expect(statusCell(word)).toBe(cell);
	});
});

describe('the source speaks', () => {
	it('is followed in each fact that is not set here, its old title among the names', () => {
		const k = follow(
			facts(),
			{ title: 'Salt Road, The', description: 'New.', status: 'hiatus' },
			9
		);
		expect(k).toMatchObject({
			title: 'Salt Road, The',
			names: ['The Salt Road'],
			old: [{ name: 'The Salt Road', at: 9 }],
			description: 'New.',
			status: 'hiatus',
			set: none,
			source: unsaid
		});
	});

	it('changes only its own side of a fact set here, and offers newer words', () => {
		const first = facts();
		const k = saved(first, {
			...to(first, 'title', 'Mine'),
			...to(first, 'description', 'My words.'),
			...to(first, 'status', 'cancelled')
		}).facts;
		const again = follow(k, { title: 'Theirs', description: 'Other.', status: 'completed' }, 200);
		expect({ ...again, source: k.source }).toEqual(k);
		expect(again.source).toEqual({ title: 'Theirs', description: 'Other.', status: 'completed' });
		expect(newerWord(again, 'title')).toBe('Theirs');
		expect(newerWord(again, 'description')).toBe('Other.');
		expect(newerWord(again, 'status')).toBe('completed');
		// The words it was set over are not newer ones.
		expect(newerWord(k, 'title')).toBeNull();
	});

	it('says nothing with a blank or a missing answer', () => {
		for (const words of [{}, { title: '  ', description: '\n', status: '' }, { title: null }])
			expect(follow(facts(), words, 9)).toEqual(facts());
	});

	it('does not put back a name the reader took off', () => {
		let k = follow(facts(), { title: 'B' }, 1);
		k = saved(k, names(k, [], ['The Salt Road'])).facts;
		k = follow(k, { title: 'The Salt Road' }, 2);
		k = follow(k, { title: 'C' }, 3);
		expect(k.title).toBe('C');
		expect(k.names).toEqual(['B']);
	});

	it('knows nothing until it speaks after a move, and the same title is then its own', () => {
		const moved = leaveSource(facts(), 50);
		expect(moved.set).toEqual({ ...none, title: 50 });
		expect(sourceWord(moved, 'title')).toBeNull();
		expect(newerWord(moved, 'title')).toBeNull();
		expect(follow(moved, { title: 'The Salt Road' }, 60)).toEqual(facts());
		const other = follow(moved, { title: 'Salt', description: 'From B.', status: 'hiatus' }, 60);
		expect(other).toMatchObject({
			title: 'The Salt Road',
			description: 'From B.',
			status: 'hiatus',
			set: { ...none, title: 50 }
		});
		expect(sourceWord(other, 'title')).toBe('Salt');
		// The first it says is nothing newer than what was there.
		expect(newerWord(other, 'title')).toBeNull();
	});
});

describe('a save', () => {
	it('sets each fact here, and keeps what the source said', () => {
		const k = facts();
		const s = saved(k, {
			...to(k, 'title', '  My   Road '),
			...to(k, 'description', 'One.\r\nTwo.'),
			...to(k, 'status', 'finished'),
			...names(k, ['Salt'])
		});
		expect(s.changed).toEqual(['title', 'names', 'description', 'status']);
		expect(s.facts).toMatchObject({
			title: 'My Road',
			names: ['The Salt Road', 'Salt'],
			old: [{ name: 'The Salt Road', at: 100 }],
			description: 'One.\nTwo.',
			status: 'completed',
			set: { title: 100, names: 100, description: 100, status: 100 },
			source: { title: 'The Salt Road', description: 'A road of salt.', status: 'ongoing' }
		});
	});

	it('is nothing when every value is already so, whatever its line breaks or its spelling', () => {
		const k = facts({ description: 'One.\nTwo.', status: 'Ongoing', names: ['Salt'] });
		expect(
			save(
				k,
				{
					...to(k, 'title', ' The Salt Road '),
					...to(k, 'description', 'One.\r\nTwo.'),
					...to(k, 'status', 'ongoing'),
					...names(k, ['Salt', 'The Salt Road', '  '], ['Never there'])
				},
				1,
				100
			)
		).toEqual({ kind: 'same' });
	});

	it('gives a fact back to the source when asked, and when its own words are typed', () => {
		const k = facts();
		const set = saved(k, {
			...to(k, 'title', 'Mine'),
			...to(k, 'description', 'Mine.'),
			...to(k, 'status', 'hiatus')
		}).facts;
		const asked = saved(set, {
			...back(set, 'title'),
			...back(set, 'description'),
			...back(set, 'status')
		}).facts;
		const typed = saved(set, {
			...to(set, 'title', 'The Salt Road'),
			...to(set, 'description', 'A road of salt.'),
			...to(set, 'status', 'ongoing')
		}).facts;
		expect(asked).toEqual(typed);
		expect(asked).toMatchObject({
			title: 'The Salt Road',
			set: none,
			source: unsaid,
			seen: unsaid
		});
		// A title is not also another name; the one it had is.
		expect(asked.names).toEqual(['Mine']);
	});

	it('saves a title and the names at once as it would in turn', () => {
		const k = facts({ names: ['Salt'] });
		const both = saved(k, { ...to(k, 'title', 'Mine'), ...names(k, ['Road', 'Mine'], ['Salt']) });
		const first = saved(k, to(k, 'title', 'Mine')).facts;
		const second = saved(first, names(first, ['Road', 'Mine'], ['Salt']), 100).facts;
		expect(both.facts.names).toEqual(second.names);
		expect(both.facts.names).toEqual(['The Salt Road', 'Road']);
		expect(both.facts.removed).toEqual(second.removed);
	});

	it('refuses, with nothing written, what can’t be kept', () => {
		const k = facts({ names: Array.from({ length: LIMITS.names }, (_, i) => `Name ${i}`) });
		const refused = (edit: SeriesEdit) => {
			const s = save(k, edit, 1, 100);
			return s.kind === 'refused' ? s.refusals : s.kind;
		};
		expect(refused(to(k, 'title', ' \t '))).toEqual([{ fact: 'title', why: 'blank' }]);
		expect(refused(to(k, 'title', 'x'.repeat(2_001)))).toEqual([{ fact: 'title', why: 'long' }]);
		expect(refused(to(k, 'title', 'x'.repeat(2_000)))).toBe('saved');
		expect(refused(names(k, ['One more']))).toEqual([{ fact: 'names', why: 'many' }]);
		expect(refused(names(k, ['One more'], ['Name 0']))).toBe('saved');
		expect(refused(names(k, ['x'.repeat(2_001)], ['Name 0']))).toEqual([
			{ fact: 'names', why: 'long' }
		]);
		expect(refused(to(k, 'description', 'x'.repeat(100_001)))).toEqual([
			{ fact: 'description', why: 'long' }
		]);
		expect(refused(to(k, 'description', 'x'.repeat(100_000)))).toBe('saved');
		expect(refused(to(k, 'status', 'licensed'))).toEqual([{ fact: 'status', why: 'cell' }]);
		// The title it had joins the list, so it takes one of the places; one already there takes none.
		const full = (n: number, over: Partial<SeriesFacts> = {}) =>
			facts({ names: k.names.slice(0, n), ...over });
		const both = (o: SeriesFacts, add: string[], title = 'Mine', remove: string[] = []) => {
			const edit = { ...to(o, 'title', title), ...names(o, add, remove) };
			const s = save(o, edit, 1, 100);
			return s.kind === 'refused' ? s.refusals : s.kind === 'saved' ? s.facts.names.length : s.kind;
		};
		const many = [{ fact: 'names', why: 'many' }];
		expect(both(full(499), ['One more'])).toEqual(many);
		expect(both(full(498), ['One more'])).toBe(500);
		expect(both(full(499), ['One more'], 'Mine', ['Name 0'])).toBe(500);
		expect(both(full(499), ['One more'], 'Name 0')).toBe(500);
		expect(both(full(499), ['The Salt Road'])).toBe(500);
		expect(both(full(499, { removed: ['The Salt Road'] }), ['One more'])).toBe(500);
		// Given back to the source, whose title isn't the one shown.
		const given = saved(full(0), to(full(0), 'title', 'Mine')).facts;
		const back2 = { ...given, names: k.names.slice(0, 499), old: [] };
		expect(save(back2, { ...back(back2, 'title'), ...names(back2, ['One more']) }, 1, 200)).toEqual(
			{ kind: 'refused', refusals: many }
		);
		// One of them is enough to stop the others.
		expect(refused({ ...to(k, 'title', ''), ...to(k, 'status', 'hiatus') })).toHaveLength(1);
	});

	it('stops at the facts another device changed, and names both values', () => {
		const open = facts();
		const now = saved(open, { ...to(open, 'title', 'Theirs'), ...names(open, ['Road']) }).facts;
		const s = save(
			now,
			{
				...to(open, 'title', 'Mine'),
				...to(open, 'description', 'Mine.'),
				...names(open, ['Salt'])
			},
			1,
			200
		);
		expect(s).toEqual({
			kind: 'conflict',
			conflicts: [
				{ fact: 'title', yours: 'Mine', theirs: 'Theirs', at: 100 },
				{ fact: 'names', yours: 'Salt', theirs: 'The Salt Road · Road', at: 100 }
			]
		});
		// One nobody else touched is saved alone, and so is the same answer on both.
		expect(save(now, to(open, 'description', 'Mine.'), 1, 200).kind).toBe('saved');
		expect(save(now, to(open, 'title', 'Theirs'), 1, 200).kind).toBe('same');
	});

	it('does not take the source’s own change for another device’s: what was typed is saved and the new words offered', () => {
		const open = facts();
		const now = follow(open, { title: 'Salt Road II' }, 50);
		const s = saved(now, to(open, 'title', 'Mine'), 200).facts;
		expect(s.title).toBe('Mine');
		expect(newerWord(s, 'title')).toBe('Salt Road II');
	});

	it('saves a title over a names list another device only added to', () => {
		const open = facts();
		const now = saved(open, names(open, ['Road'])).facts;
		expect(saved(now, to(open, 'title', 'Mine'), 200).facts.names).toEqual([
			'Road',
			'The Salt Road'
		]);
	});

	it('KEEP THESE stops the offer until the source says something else', () => {
		const open = facts();
		let k = saved(open, to(open, 'title', 'Mine')).facts;
		k = follow(k, { title: 'B' }, 110);
		const kept = saved(k, { keep: { title: 'B' } }, 120);
		expect(kept.changed).toEqual([]);
		expect(newerWord(kept.facts, 'title')).toBeNull();
		expect(newerWord(follow(kept.facts, { title: 'B' }, 130), 'title')).toBeNull();
		expect(newerWord(follow(kept.facts, { title: 'C' }, 130), 'title')).toBe('C');
		const undone = putBack(kept.facts, posted(kept.undo));
		expect(undone.offered).toEqual(['title']);
		expect(newerWord(undone.facts, 'title')).toBe('B');
		expect(putBack(undone.facts, posted(kept.undo)).already).toBe(true);
	});
});

describe('what was typed, against what the page opened with', () => {
	const blank = (k: SeriesFacts) => ({
		title: k.title,
		names: k.names,
		description: k.description,
		status: k.status,
		keep: {}
	});

	it('is no change while every field says what it did, however it came back from a form', () => {
		const k = facts({ names: ['Salt'], description: 'One.\nTwo.', status: 'Ongoing' });
		const opened = openedFacts(k);
		expect(editOf(opened, blank(k))).toEqual({});
		expect(
			editOf(opened, {
				title: ' The  Salt Road ',
				names: ['Salt', ' '],
				description: 'One.\r\nTwo.',
				status: 'ongoing',
				keep: {}
			})
		).toEqual({});
		// What the page posts back holds no synopsis: two long ones would not fit a request.
		expect(JSON.stringify(opened)).not.toContain('One.');
	});

	it('tells the other names by their words, whatever the spaces they are stored with', () => {
		const spaced = facts({ title: 'Foo  Bar', names: ['Salt  Road', 'Other'] });
		const opened = openedFacts(spaced);
		expect(editOf(opened, blank(spaced))).toEqual({});
		// A form posts a name's line break as two characters.
		const broken = facts({ names: ['Salt\nRoad'] });
		expect(editOf(openedFacts(broken), { ...blank(broken), names: ['Salt\r\nRoad'] })).toEqual({});

		// A title alone: its old one joins as it was spelled, and the rest stay as they are.
		const named = saved(spaced, editOf(opened, { ...blank(spaced), title: 'Mine' }));
		expect(named.changed).toEqual(['title']);
		expect(named.facts.names).toEqual(['Salt  Road', 'Other', 'Foo  Bar']);
		expect(factsIn(editOf(openedFacts(named.facts), blank(named.facts)))).toEqual([]);

		const gone = saved(spaced, editOf(opened, { ...blank(spaced), names: ['Other'] })).facts;
		expect(gone).toMatchObject({ names: ['Other'], removed: ['Salt  Road'] });
		// Added again, it is off the list of those taken off.
		const again = saved(gone, names(gone, ['Salt Road']));
		expect(again.facts).toMatchObject({ names: ['Other', 'Salt Road'], removed: [] });
		// UNDO has it taken off again, though the source's new title has joined the list since.
		const renamed = follow(again.facts, { title: 'Bar' }, 150);
		expect(putBack(renamed, again.undo).facts).toMatchObject({
			names: ['Other', 'Foo  Bar'],
			removed: ['Salt  Road']
		});

		// Its folded spelling adds nothing, beside it or in its place, nor does the title's.
		for (const list of [
			['Salt  Road', 'Other', 'Salt Road'],
			['Salt Road', 'Other']
		])
			expect(editOf(opened, { ...blank(spaced), names: list })).toEqual({});
		expect(save(spaced, names(spaced, ['Salt Road', 'Foo Bar']), 1, 100).kind).toBe('same');
		// Two spellings of one name, as older renames could leave them: one can go alone.
		const two = facts({ names: ['Salt  Road', 'Salt Road'] });
		const left = editOf(openedFacts(two), { ...blank(two), names: ['Salt Road'] });
		expect(left.names).toMatchObject({ add: [], remove: ['Salt  Road'] });
		expect(saved(two, left).facts.names).toEqual(['Salt Road']);
	});

	it('finds no conflict in a name another device kept with other spaces', () => {
		const open = facts({ names: ['Salt  Road'] });
		const now = { ...open, names: ['Salt Road'], set: { ...none, names: 50 } };
		const s = save(now, names(open, ['Extra']), 1, 100);
		expect(s.kind === 'saved' && s.facts.names).toEqual(['Salt Road', 'Extra']);
		// Both devices added the same one, and the other one kept the first with other spaces.
		const both = { ...open, names: ['Salt Road', 'Extra'], set: { ...none, names: 50 } };
		expect(save(both, names(open, ['Extra']), 1, 100).kind).toBe('same');
	});

	it('names each change, and the source’s own words are the source’s again', () => {
		const k = facts();
		const mine = saved(k, {
			...to(k, 'title', 'Mine'),
			...to(k, 'description', 'Mine.'),
			...names(k, ['A', 'B'])
		}).facts;
		const edit = editOf(openedFacts(mine), {
			...blank(mine),
			title: 'The Salt Road',
			names: ['The Salt Road', 'B', 'C'],
			description: 'A road of salt.',
			status: 'hiatus'
		});
		expect(edit.title).toMatchObject({ source: true });
		expect(edit.description).toMatchObject({ source: true });
		expect(edit.status).toMatchObject({ to: 'hiatus' });
		expect(edit.names).toMatchObject({ add: ['C'], remove: ['A'] });
		expect(factsIn(edit)).toEqual(['title', 'names', 'description', 'status']);
	});

	it('a show’s title is the source’s again only when asked for, also where it is the very same', () => {
		const show = nameHere(facts({ title: 'Lanterns' }), 'Lamps', 50);
		const ofShow = { show: true };
		const typed = { ...blank(show), title: 'Lanterns' };
		const named = editOf(openedFacts(show), typed, ofShow);
		expect(named.title).toMatchObject({ to: 'Lanterns' });
		const asked = editOf(openedFacts(show), { ...typed, asked: true }, ofShow);
		expect(asked.title).toMatchObject({ source: true });
		// Any other series’ is, either way.
		expect(editOf(openedFacts(show), typed).title).toMatchObject({ source: true });

		const by = (edit: SeriesEdit, k = show, at = 100) => {
			const s = save(k, edit, 1, at, undefined, undefined, ofShow);
			if (s.kind !== 'saved') throw new Error(`not saved: ${JSON.stringify(s)}`);
			return s;
		};
		const held = by(named);
		expect(held.facts).toMatchObject({ title: 'Lanterns', set: { title: 100 } });
		expect(follow(held.facts, { title: 'Lanterns S1' }, 110, ofShow).title).toBe('Lanterns');
		expect(putBack(held.facts, posted(held.undo)).facts).toEqual(show);

		// Called what its source says by now: no change typed, and one when asked.
		const same = openedFacts(held.facts);
		expect(editOf(same, blank(held.facts), ofShow)).toEqual({});
		const given = by(editOf(same, { ...blank(held.facts), asked: true }, ofShow), held.facts, 200);
		expect(given).toMatchObject({ changed: ['title'], facts: { set: { title: null } } });
		expect(follow(given.facts, { title: 'Lanterns S1' }, 210, ofShow).title).toBe('Lanterns S1');
		expect(putBack(given.facts, posted(given.undo)).facts).toEqual(held.facts);

		// Its synopsis follows the rule every series has.
		const told = by(to(show, 'description', 'Mine.')).facts;
		const back = editOf(
			openedFacts(told),
			{ ...blank(told), description: 'A road of salt.' },
			ofShow
		);
		expect(back.description).toMatchObject({ source: true });
		expect(
			by(to(told, 'description', 'A road of salt.'), told, 300).facts.set.description
		).toBeNull();
	});

	it('KEEP THESE is a change by itself, and none once the words are typed over', () => {
		const k = follow(saved(facts(), to(facts(), 'title', 'Mine')).facts, { title: 'B' }, 110);
		const kept = { ...blank(k), keep: { title: 'B' } };
		expect(factsIn(editOf(openedFacts(k), kept))).toEqual(['title']);
		expect(editOf(openedFacts(k), { ...kept, title: 'C' })).not.toHaveProperty('keep');
	});

	it('a synopsis the source changed while the page was open is offered after the save', () => {
		const open = facts();
		const edit = editOf(openedFacts(open), { ...blank(open), description: 'Mine.' });
		const s = saved(follow(open, { description: 'Newer.' }, 50), edit, 100).facts;
		expect(s.description).toBe('Mine.');
		expect(newerWord(s, 'description')).toBe('Newer.');
		expect(newerWord(saved(open, edit, 100).facts, 'description')).toBeNull();
	});

	it('signs a text by its words alone', () => {
		expect(sign('a road')).toBe(sign('a road'));
		const some = ['', 'a', 'b', 'ab', 'ba', 'a road', 'a Road', '道', 'x'.repeat(5_000)];
		expect(new Set(some.map(sign)).size).toBe(some.length);
	});
});

describe('UNDO', () => {
	const every = (k: SeriesFacts): Record<string, SeriesEdit> => ({
		title: to(k, 'title', 'Mine'),
		names: names(k, ['Road'], ['Salt']),
		description: to(k, 'description', ''),
		status: to(k, 'status', 'cancelled'),
		all: {
			...to(k, 'title', 'Mine'),
			...names(k, ['Road', 'Salt II'], ['Salt']),
			...to(k, 'description', 'Mine.'),
			...to(k, 'status', 'hiatus')
		}
	});

	it('puts back exactly what the save changed, whose it was with it', () => {
		const sourced = facts({ names: ['Salt'], old: [{ name: 'Salt', at: 0 }], removed: ['Road'] });
		const mine = saved(sourced, every(sourced).all, 50).facts;
		for (const k of [sourced, mine]) {
			const edits = {
				...every(k),
				given: { ...back(k, 'title'), ...back(k, 'description') },
				renamed: to(k, 'title', 'Salt II')
			};
			for (const [what, edit] of Object.entries(edits)) {
				const s = save(k, edit, 1, 100);
				if (s.kind !== 'saved') continue;
				const out = putBack(s.facts, posted(s.undo));
				expect(out.facts, what).toEqual(k);
				expect(out.back, what).toEqual(s.changed);
				expect(out.not, what).toEqual([]);
				expect(putBack(out.facts, posted(s.undo)), what).toMatchObject({
					facts: k,
					back: [],
					not: [],
					already: true
				});
			}
		}
	});

	it('leaves a fact someone changed since, puts back the rest, and says which', () => {
		const k = facts({ names: ['Salt'] });
		const s = saved(k, every(k).all);
		const later = saved(s.facts, to(s.facts, 'title', 'Later'), 200).facts;
		const out = putBack(later, s.undo);
		expect(out.not).toEqual(['title']);
		expect(out.back).toEqual(['names', 'description', 'status']);
		expect(out.facts).toMatchObject({
			title: 'Later',
			description: 'A road of salt.',
			status: 'ongoing'
		});
		// The save's own names go, and the later title's old name stays.
		expect([...out.facts.names].sort()).toEqual(['Mine', 'Salt', 'The Salt Road']);

		const listed = saved(s.facts, names(s.facts, ['Third']), 200).facts;
		const rest = putBack(listed, s.undo);
		expect(rest.not).toEqual(['names']);
		expect(rest.facts.title).toBe('The Salt Road');
		expect(rest.facts.names).toEqual(['Road', 'Salt II', 'Third']);
	});

	it('gives the source’s words of now, not those of the save', () => {
		const k = facts();
		const s = saved(k, every(k).all);
		const spoke = follow(s.facts, { title: 'B', description: 'B.', status: 'completed' }, 150);
		const out = putBack(spoke, s.undo);
		expect(out.facts).toMatchObject({
			title: 'B',
			description: 'B.',
			status: 'completed',
			set: none,
			source: unsaid
		});
		expect(out.facts.names).toEqual(['The Salt Road']);
	});

	it('puts the reader’s own words back over a source that spoke since they were given back', () => {
		const k = facts();
		const mine = saved(k, to(k, 'title', 'Mine')).facts;
		const given = saved(mine, back(mine, 'title'), 200);
		const spoke = follow(given.facts, { title: 'B' }, 250);
		const out = putBack(spoke, given.undo);
		expect(out.back).toEqual(['title']);
		expect(out.facts.title).toBe('Mine');
		expect(out.facts.set.title).toBe(100);
		expect(newerWord(out.facts, 'title')).toBe('B');
		expect(out.facts.names).not.toContain('Mine');
	});
});

describe('facts older than their marks, and two series found to be one', () => {
	it('reads a rename from the first of the other names', () => {
		expect(unmarked('Mine', ['Came With', 'Second'])).toMatchObject({
			set: { title: 0 },
			source: { title: 'Came With' },
			old: [
				{ name: 'Came With', at: 0 },
				{ name: 'Second', at: 0 }
			]
		});
		expect(unmarked('Came With', ['Came With'])).toMatchObject({ set: none, source: unsaid });
		expect(unmarked('Came With', [])).toMatchObject({ set: none, source: unsaid, old: [] });
		expect(unmarked('A Show', [], () => true)).toMatchObject({
			set: { title: 0 },
			source: unsaid,
			seen: unsaid
		});
	});

	it('carries what was set on the one that goes, unless the other was set later', () => {
		const open = facts({ title: 'Folder' });
		const from = saved(open, {
			...to(open, 'title', 'Mine'),
			...to(open, 'description', 'Mine.'),
			...names(open, ['Road'])
		}).facts;
		const into = facts();
		expect(carry(from, into)).toMatchObject({
			title: 'Mine',
			description: 'Mine.',
			status: 'ongoing',
			set: { title: 100, description: 100, status: null },
			source: { title: 'The Salt Road', description: 'A road of salt.' },
			names: ['The Salt Road', 'Folder', 'Road']
		});
		const later = saved(into, to(into, 'title', 'Later'), 200).facts;
		expect(carry(from, later)).toMatchObject({ title: 'Later', description: 'Mine.' });
		expect(carry(from, later).names).toContain('Mine');
		expect(carry(facts({ title: 'Folder' }), into)).toEqual(into);
	});

	it('keeps a show’s name over its seasons’', () => {
		const show = nameHere(facts({ title: 'Salt S1' }), 'Salt', 100);
		expect(show).toMatchObject({ title: 'Salt', names: [], source: { title: 'Salt S1' } });
		// An old take-out's title that is the folder's is nothing the reader set.
		expect(nameHere(facts(), 'The Salt Road', 100, { oldName: true })).toEqual(facts());
		const next = keepName(show, facts({ title: 'Salt S2' }), 200);
		expect(next).toMatchObject({
			title: 'Salt',
			set: { title: 100 },
			source: { title: 'Salt S2' }
		});
		expect(follow(next, { title: 'Salt S2' }, 300).title).toBe('Salt');
	});

	it('holds a show’s name that is also a season’s title', () => {
		const held = { title: 'The Salt Road', names: [], set: { title: 100 } };
		const show = nameHere(facts(), 'The Salt Road', 100);
		expect(show).toMatchObject({ ...held, source: { title: 'The Salt Road' } });
		const same = follow(show, { title: 'The Salt Road' }, 200);
		expect(same).toMatchObject(held);
		expect(follow(same, { title: 'Salt S1' }, 300)).toMatchObject(held);
		// Also where the next season's is the same one, when the first leaves.
		const next = keepName(show, facts(), 200);
		expect(follow(next, { title: 'Salt S2' }, 300)).toMatchObject(held);
		// And where what the source says wasn't known (a MOVE): its first answer takes nothing back.
		const moved = leaveSource(show, 200);
		const spoke = follow(moved, { title: 'The Salt Road' }, 300, { show: true });
		expect(follow(spoke, { title: 'Salt S1' }, 400, { show: true })).toMatchObject(held);
		expect(newerWord(spoke, 'title')).toBeNull();
		expect(follow(moved, { title: 'The Salt Road' }, 300).set.title).toBeNull();
	});

	it('folds a synopsis’s line breaks and nothing else of it', () => {
		expect(foldText(' a\r\n\r\n b \rc')).toBe(' a\n\n b \nc');
		expect(foldText(' \r\n ')).toBe('');
	});
});
