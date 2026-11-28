/**
 * The Japanese pack's words in the panel (doc/JAPANESE.md, "The panel"):
 * JMdict's parts of speech and kuromoji's base form. Pure.
 */

/**
 * JMdict's part-of-speech codes (jmdict-simplified) as the panel names them:
 * "GODAN VERB · TRANSITIVE". Codes not listed read as themselves, upper case.
 */
const POS: Record<string, string> = {
	n: 'NOUN',
	'n-adv': 'ADVERBIAL NOUN',
	'n-t': 'NOUN (TEMPORAL)',
	'n-suf': 'NOUN SUFFIX',
	'n-pref': 'NOUN PREFIX',
	pn: 'PRONOUN',
	'adj-i': 'I-ADJECTIVE',
	'adj-ix': 'I-ADJECTIVE (YOI/II)',
	'adj-na': 'NA-ADJECTIVE',
	'adj-no': 'NO-ADJECTIVE',
	'adj-pn': 'PRE-NOUN ADJECTIVAL',
	'adj-t': 'TARU-ADJECTIVE',
	'adj-f': 'PRENOMINAL',
	adv: 'ADVERB',
	'adv-to': 'ADVERB (TO)',
	aux: 'AUXILIARY',
	'aux-v': 'AUXILIARY VERB',
	'aux-adj': 'AUXILIARY ADJECTIVE',
	conj: 'CONJUNCTION',
	cop: 'COPULA',
	ctr: 'COUNTER',
	exp: 'EXPRESSION',
	int: 'INTERJECTION',
	num: 'NUMERIC',
	pref: 'PREFIX',
	suf: 'SUFFIX',
	prt: 'PARTICLE',
	v1: 'ICHIDAN VERB',
	'v1-s': 'ICHIDAN VERB (KURERU)',
	v5aru: 'GODAN VERB (ARU)',
	v5b: 'GODAN VERB',
	v5g: 'GODAN VERB',
	v5k: 'GODAN VERB',
	'v5k-s': 'GODAN VERB (IKU)',
	v5m: 'GODAN VERB',
	v5n: 'GODAN VERB',
	v5r: 'GODAN VERB',
	'v5r-i': 'GODAN VERB (IRREGULAR)',
	v5s: 'GODAN VERB',
	v5t: 'GODAN VERB',
	v5u: 'GODAN VERB',
	'v5u-s': 'GODAN VERB (SPECIAL)',
	vk: 'KURU VERB',
	vs: 'SURU VERB',
	'vs-i': 'SURU VERB',
	'vs-s': 'SURU VERB (SPECIAL)',
	vz: 'ZURU VERB',
	vi: 'INTRANSITIVE',
	vt: 'TRANSITIVE'
};

export function posLabel(codes: string[]): string {
	return [...new Set(codes.map((c) => POS[c] ?? c.toUpperCase()))].join(' · ');
}

/** "描いた ← 描く": the form met and the one looked up, when they differ. */
export function inflection(surface: string, lemma: string): string {
	return surface && lemma && surface !== lemma ? `${surface} ← ${lemma}` : '';
}
