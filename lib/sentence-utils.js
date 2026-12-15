/**
 * Deterministic sentence segmentation for verbatim slide and webpage reading.
 * Preserves block boundaries (headings, bullets, paragraphs) so items without
 * trailing full stops remain discrete steps, while avoiding false breaks on
 * decimals, URLs, and common abbreviations.
 */

const NON_TERMINAL_ABBR_RE =
  /(?:\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|Mt|vs|etc|Fig|Eq|No|Vol|Ch|Sec|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec)|(?:e\.g|i\.e|U\.S|U\.K))\.\s*$/i;

const LIST_ORDINAL_ONLY_RE = /^\d+\.\s*$/;

function segmentBlockFallback(block) {
  return block.match(/[^.!?]+(?:[.!?]+["')\]]*|$)/g) || [block];
}

function segmentBlockRaw(block) {
  if (typeof Intl?.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
    return Array.from(segmenter.segment(block), (item) => item.segment);
  }
  return segmentBlockFallback(block);
}

function mergeFalseBoundarySplits(rawSegments) {
  const merged = [];

  for (const raw of rawSegments) {
    const trimmed = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;

    if (merged.length > 0) {
      const prev = merged[merged.length - 1];
      if (NON_TERMINAL_ABBR_RE.test(prev) || LIST_ORDINAL_ONLY_RE.test(prev)) {
        merged[merged.length - 1] = `${prev} ${trimmed}`;
        continue;
      }
    }

    merged.push(trimmed);
  }

  return merged;
}

/**
 * Split verbatim slide or webpage text into an ordered list of sentences.
 * @param {string} text
 * @returns {string[]}
 */
export function splitIntoSentences(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const sentences = [];
  for (const block of blocks) {
    const rawSegments = segmentBlockRaw(block);
    const cleanedSegments = mergeFalseBoundarySplits(rawSegments);
    for (const seg of cleanedSegments) {
      if (seg) sentences.push(seg);
    }
  }

  return sentences;
}
