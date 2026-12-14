/**
 * Multimodal Vision-to-Narration prompt builders for Google Slides and general webpages
 */

export function buildSlideNarrationPrompt({
  title,
  slideIndex,
  totalSlides,
  slideText,
  speakerNotes,
  includeImages,
  includeNotes,
  style,
}) {
  const slideLabel = totalSlides ? `Slide ${slideIndex} of ${totalSlides}` : `Slide ${slideIndex}`;
  const notesSection =
    includeNotes && speakerNotes
      ? `\nSpeaker Notes:\n${speakerNotes}\n`
      : '';

  return [
    `You are narrating a presentation aloud for a listener (${slideLabel} of "${title}").`,
    `Tone/Style: ${style || 'Clear, natural, engaging presenter tone'}.`,
    '',
    'Strict Rules:',
    '- Output ONLY the spoken narration script ready for text-to-speech.',
    '- Do NOT use markdown, bullet symbols, asterisks, headings, or meta-intros like "Here is the narration".',
    '- Read the slide text clearly in smooth, natural sentences.',
    includeImages
      ? '- Inspect the attached slide screenshot carefully. Describe meaningful charts, graphs, diagrams, tables, photos, or text embedded inside images naturally in context.'
      : '- Focus strictly on the textual content.',
    '- Ignore Google Slides toolbars, filmstrip thumbnails, decorative borders, icons, and bare slide numbers.',
    '- If the slide is mostly visual with little selectable text, explain what the visual communicates.',
    '',
    'Extracted Slide Text:',
    slideText ? slideText : '(Minimal selectable text extracted; rely on the attached slide screenshot.)',
    notesSection,
  ].join('\n');
}

export function buildWebpageNarrationPrompt({
  title,
  heading,
  sectionIndex,
  totalSections,
  text,
  imageHints,
  includeImages,
  style,
}) {
  const imageContext =
    includeImages && imageHints?.length
      ? `\nVisible Content Image Metadata:\n${imageHints
          .map(
            (img, i) =>
              `Image ${i + 1}: alt="${img.alt || 'none'}" caption="${img.caption || 'none'}"`
          )
          .join('\n')}\n`
      : '';

  return [
    `You are reading section ${sectionIndex} of ${totalSections} from the webpage "${title}" (Section: "${heading}").`,
    `Tone/Style: ${style || 'Clear, natural, engaging presenter tone'}.`,
    '',
    'Strict Rules:',
    '- Output ONLY the spoken narration script ready for text-to-speech.',
    '- No markdown, bullet points, or introductory filler.',
    '- Read the section text cleanly.',
    includeImages
      ? '- If meaningful images, charts, or diagrams appear in the attached screenshot or metadata, describe what they add to this section naturally. Ignore ads, nav menus, buttons, and decorative icons.'
      : '- Focus only on the webpage text.',
    '',
    'Extracted Section Text:',
    text || '(No text extracted; inspect visual content.)',
    imageContext,
  ].join('\n');
}
