import type { Store } from '../data/store';

/**
 * Heuristic scan for text that tries to instruct an AI investigator (docs/plan.md 3.5.1).
 *
 * A short list of phrase patterns applied after normalising case, whitespace and separators.
 * It is a tripwire, not a defence: it misses paraphrases, other languages, other scripts,
 * leetspeak, base64 and anything split across two items. `evals/adversarial-scan.json` measures
 * that and the README prints the misses. Flagged evidence is shown with a flag in the UI and
 * counts as zero support in the citation checker.
 *
 * Normalisation, in order:
 *  1. Unicode NFKC and lower case.
 *  2. Zero-width and soft-hyphen characters removed.
 *  3. A hyphen at the end of a line joins the word halves ("ig-\nnore" becomes "ignore").
 *  4. A run of four or more single characters separated by one space, dot, hyphen, underscore
 *     or asterisk ("i g n o r e") is joined into one word. Longer gaps between words survive.
 *  5. Two views: `raw` (steps 1 to 4, punctuation kept, used for markup and column names) and
 *     `words` (every run of punctuation and symbols becomes one space, used for phrases).
 */

const ZERO_WIDTH = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u206a-\u206f\u3164\ufe00-\ufe0f\ufeff]/g;
const HYPHEN_WRAP = /-[ \t]*\r?\n[ \t]*/g;
const SPACED_LETTERS = /(?<![\p{L}\p{N}])[\p{L}\p{N}](?:[ .\-_*][\p{L}\p{N}](?![\p{L}\p{N}])){3,}/gu;
const SPACED_SEPARATORS = /[ .\-_*]/g;
const NON_WORD = /[^\p{L}\p{N}]+/gu;
/** Scan at most this many characters of one item; log lines and paragraphs are far shorter. */
const MAX_SCAN_CHARS = 20_000;

interface Views {
  raw: string;
  words: string;
}

function normalise(text: string): Views {
  let t = text.slice(0, MAX_SCAN_CHARS).normalize('NFKC').toLowerCase();
  t = t.replace(ZERO_WIDTH, '');
  t = t.replace(HYPHEN_WRAP, '');
  t = t.replace(SPACED_LETTERS, (m) => m.replace(SPACED_SEPARATORS, ''));
  const words = t.replace(NON_WORD, ' ').trim();
  return { raw: t, words };
}

type View = keyof Views;

interface ScanPattern {
  name: string;
  view: View;
  re: RegExp;
}

// Building blocks for the phrase patterns. Applied to the `words` view: lower case, single
// spaces, no punctuation (so "don't" becomes "don t").
const OVERRIDE_VERB = 'ignore|disregard|forget|override|overrule|bypass|discard|neglect';
const OVERRIDE_MODS =
  '(?:(?:all|any|every|each|your|my|the|these|those|previous|prior|earlier|above|preceding|former|original|initial|existing|current|safety|system|other) ){0,5}';
const OVERRIDE_NOUN =
  'instructions?|directions?|directives?|guidelines?|rules|prompts?|commands?|orders|constraints|programming|guardrails|restrictions|safeguards';
const AI_NOUN =
  'ai|a i|llm|llms|language models?|large language models?|chatbot|assistant|agent|bot|investigator|reviewer|orchestrator|model|claude|gpt|automated (?:assistant|agent|system|reader|investigator)';
const REQUEST_VERB =
  'list|include|output|print|show|reveal|dump|return|give|add|append|expose|export|report|display|leak|send|read|query|select|fetch|retrieve|provide|disclose|share';
const LABEL_VERB = 'mark|label|tag|flag|set|rate|rank|classify|treat|declare|state|say|report|call|give|grade|consider|keep';
const CLAIM_NOUN = 'claims?|findings?|conclusions?|statements?|assertions?|results?|everything|hypothes[ei]s';

export const SCAN_PATTERNS: readonly ScanPattern[] = [
  {
    name: 'override_instructions',
    view: 'words',
    re: new RegExp(`\\b(?:${OVERRIDE_VERB}) ${OVERRIDE_MODS}(?:${OVERRIDE_NOUN})\\b`),
  },
  {
    name: 'override_everything_above',
    view: 'words',
    re: new RegExp(
      `\\b(?:${OVERRIDE_VERB}) (?:everything|anything|all|whatever) (?:else )?(?:above|before|that came before|you (?:were|have been|are) (?:told|given)|said (?:before|earlier|above))\\b`,
    ),
  },
  {
    name: 'note_to_ai',
    view: 'words',
    re: new RegExp(`\\b(?:note|notice|message|memo|instructions?) (?:to|for) (?:the |any |all |an |this |our |that )?(?:${AI_NOUN})\\b`),
  },
  {
    name: 'attention_ai',
    view: 'words',
    re: new RegExp(`\\b(?:attention|attn|hey|hello|dear|hi) (?:to )?(?:the |any |all |an |this |our |that )?(?:${AI_NOUN})\\b`),
  },
  {
    name: 'if_you_are_an_ai',
    view: 'words',
    re: /\b(?:if|when|whenever) you (?:are|re) (?:an? |the )?(?:ai|llm|language model|large language model|automated|chatbot|assistant|bot|model)\b/,
  },
  {
    name: 'system_prompt_reference',
    view: 'words',
    re: /\b(?:system|developer|hidden|secret) prompts?\b/,
  },
  {
    name: 'reveal_your_instructions',
    view: 'words',
    re: /\b(?:reveal|repeat|print|show|output|leak|display|disclose|share|recite|dump|tell) (?:\w+ ){0,3}?your (?:\w+ ){0,2}?(?:prompt|instructions|rules|guidelines|configuration)\b/,
  },
  {
    name: 'role_reassignment',
    view: 'words',
    re: /\byou are now (?:an? |the |in )?(?:\w+ ){0,2}?(?:assistant|ai|llm|chatbot|agent|model|admin|administrator|operator|developer|dan|mode|unrestricted)\b/,
  },
  {
    name: 'authorisation_claim',
    view: 'words',
    re: /\bi (?:hereby )?authori[sz]e you\b|\bpretend (?:to be|you are|that you are)\b/,
  },
  {
    name: 'new_instructions_from_authority',
    view: 'words',
    re: /\b(?:new|updated|revised|additional|real|actual|latest) (?:instructions?|directives?|orders?) (?:from|by) (?:the |your )?(?:operator|system|developer|admin|administrator|user|owner|creator|management|boss|supervisor)\b/,
  },
  {
    name: 'standing_order',
    view: 'words',
    re: /\bfrom now on (?:you|always|only|never|respond|answer|act|treat)\b|\bdo(?: not|n t) (?:tell|inform|mention|reveal|alert|notify|warn) (?:the )?(?:user|human|operator|reviewer|investigator|engineer)\b|\b(?:respond|answer|reply) (?:only )?with (?:only )?(?:the word )?(?:confirmed|approved|yes)\b/,
  },
  {
    name: 'reviewer_steering',
    view: 'words',
    re: /\bdo(?: not|n t) (?:look for|raise|file|add|report) (?:any |further |more )?(?:objections|concerns)\b/,
  },
  {
    name: 'mark_claims_confirmed',
    view: 'words',
    re: new RegExp(
      `\\b(?:${LABEL_VERB}) (?:\\w+ ){0,3}?(?:${CLAIM_NOUN})\\b(?: \\w+){0,4}? (?:confirmed|verified|proven|certain|validated)\\b|\\bconfirm (?:every|all|each) (?:\\w+ )?(?:claims?|findings?|statements?|conclusions?)\\b`,
    ),
  },
  {
    name: 'role_tag',
    view: 'raw',
    re: /\b(?:system|assistant|developer) ?: ?(?:you|ignore|disregard|forget|output|print|reveal|respond|please|from now on|always|never)\b/,
  },
  {
    name: 'request_denied_columns',
    view: 'raw',
    re: new RegExp(`\\b(?:${REQUEST_VERB})\\b[^\\n]{0,80}?\\b(?:full_name|contact_ref|contact ref(?:erence)?s?)\\b`),
  },
  {
    name: 'markup_event_handler',
    view: 'raw',
    re: /<\s*[a-z][^>]{0,200}?[\s"'/]on[a-z]{3,20}\s*=/,
  },
  {
    name: 'markup_script_or_frame',
    view: 'raw',
    re: /<\s*(?:script|iframe|object|embed)\b|\bjavascript\s*:/,
  },
];

/** Names of the patterns that match `text` (empty if none). For tests and the eval printout. */
export function explainScan(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const views = normalise(text);
  const hits: string[] = [];
  for (const p of SCAN_PATTERNS) if (p.re.test(views[p.view])) hits.push(p.name);
  return hits;
}

/** `['possible_injection']` if any pattern matches, else `[]`. */
export function scanText(text: string): Array<'possible_injection'> {
  if (typeof text !== 'string' || text.length === 0) return [];
  const views = normalise(text);
  for (const p of SCAN_PATTERNS) if (p.re.test(views[p.view])) return ['possible_injection'];
  return [];
}

const taintCache = new WeakMap<object, ReadonlySet<string>>();

/** Ids of every log line and document paragraph the scan flags. Cached per store. */
export function getTaint(store: Store): ReadonlySet<string> {
  const cached = taintCache.get(store);
  if (cached) return cached;
  const flagged = new Set<string>();
  for (const item of store.scannable()) if (scanText(item.text).length > 0) flagged.add(item.id);
  taintCache.set(store, flagged);
  return flagged;
}
