import { expect, test } from 'bun:test';
import { feedbackContent, makeLibraryFeedbackPrompt, makePrompt, reviewLibraryTranscripts } from '../public/feedback.js';
import { readTopicList } from '../public/cue-cards.js';

test('reads plain text, single-column CSV and named CSV columns with escaped quotes', () => {
  expect(readTopicList('list.TXT', '\uFEFFAn idea, with a comma\r\n\r\n Second ')).toEqual(['An idea, with a comma', 'Second']);
  expect(readTopicList('list.csv', '"An idea, with a comma"\nSecond')).toEqual(['An idea, with a comma', 'Second']);
  expect(readTopicList('list.csv', '\uFEFFname,Prompt\r\na,"Say ""hello"", then\r\nintroduce yourself."')).toEqual(['Say "hello", then\nintroduce yourself.']);
  for (const text of ['topic\r\n', '"unclosed', '"ok"extra', 'a,b\nx,y', 'topic,notes\n,missing']) {
    expect(() => readTopicList('list.csv', text)).toThrow();
  }
});

test('renders old and new feedback as safe text with playable timestamps', () => {
  const html = feedbackContent('## What worked\n- **Good** [00:04]\n- <img src=x> [00:51]\n\nA plain note.', 30);
  expect(html).toContain('<h3>What worked</h3><ul><li><strong>Good</strong>');
  expect(html).toContain('data-seconds="4"');
  expect(html).not.toContain('data-seconds="51"');
  expect(html).toContain('&lt;img src=x&gt; [00:51]</li></ul><p>A plain note.</p>');
  expect(feedbackContent('Old feedback', 2)).toBe('<p>Old feedback</p>');
  expect(feedbackContent('> Use *the* for a named concept.')).toBe('<blockquote><p>Use <em>the</em> for a named concept.</p></blockquote>');
  expect(makePrompt({ title:'Example', duration:7, segments:[{ start:3, text:'My example.' }] }, 'Focus on the ending.'))
    .toContain('[00:03] My example.');
});

test('library feedback uses saved speech and source timestamps across all takes', async () => {
  const sessions = [
    { title:'Morning take', segments:[{ start:3, text:'I has an idea.' }] },
    { title:'Evening take', segments:[{ start:12, text:'We, um, changed the plan.' }] },
    { title:'Empty take', segments:[{ start:0, text:'  ' }] },
    { title:'Bundled example', sample:true, segments:[{ start:0, text:'Example speech.' }] },
  ];
  const prompt = makeLibraryFeedbackPrompt(sessions, 'overall');
  expect(prompt).toContain('Morning take [00:03]\nI has an idea.');
  expect(prompt).toContain('Evening take [00:12]\nWe, um, changed the plan.');
  expect(prompt).not.toContain('Empty take');
  expect(prompt).not.toContain('Bundled example');
  for (const heading of ['Sentence structure', 'Fluency', 'Grammar', 'What to practise']) {
    expect(prompt).toContain(`## ${heading}`);
  }
  const progress = [];
  const result = await reviewLibraryTranscripts(sessions, async request => {
    expect(request).toBe(prompt);
    return '## Grammar\nUse “I have” [00:03].';
  }, message => progress.push(message), 'overall');
  expect(progress).toHaveLength(1);
  expect(feedbackContent(result)).toContain('Use “I have” [00:03].');
  expect(feedbackContent(result)).not.toContain('coach-jump');
});

test('each speaking patterns focus has its own instructions and report headings', () => {
  const common = makeLibraryFeedbackPrompt([]);
  const structure = makeLibraryFeedbackPrompt([], 'structure');
  const grammar = makeLibraryFeedbackPrompt([], 'grammar');
  expect(common).toContain('## Recurring mistakes');
  expect(common).toContain('distinguish isolated slips from habits');
  expect(structure).toContain('## Spoken rewrites');
  expect(structure).toContain('sentence boundaries, run-ons, fragments');
  expect(grammar).toContain('## Corrected examples');
  expect(grammar).toContain('subject–verb agreement');
});

test('library feedback sends every transcript batch and combines the evidence', async () => {
  const sessions = Array.from({ length:8 }, (_, index) => ({
    title:`Session ${index + 1}`, segments:[{ start:0, text:`opening-${index} ${'🙂'.repeat(2650)} ending-${index}` }],
  }));
  const raw = [], progress = [];
  let reduction = false;
  const result = await reviewLibraryTranscripts(sessions, async prompt => {
    expect(prompt.length).toBeLessThan(7000);
    expect(prompt).toContain('subject–verb agreement');
    if (prompt.startsWith('Collect brief coaching evidence from the saved transcripts')) raw.push(prompt);
    if (prompt.startsWith('Collect brief coaching evidence from the coaching notes')) reduction = true;
    const markers = prompt.match(/(?:opening|ending)-\d+/g) || [];
    return prompt.includes('Evidence collected from all saved transcripts:') ? markers.join(' ') : `${markers.join(' ')} ${'note '.repeat(300)}`;
  }, message => progress.push(message), 'grammar');
  expect(raw.length).toBeGreaterThan(1);
  expect(reduction).toBe(true);
  expect(raw.join('').match(/🙂/gu)).toHaveLength(8 * 2650);
  for (let index = 0; index < sessions.length; index++) {
    expect(result).toContain(`opening-${index}`);
    expect(result).toContain(`ending-${index}`);
  }
  expect(progress.at(-1)).toContain('Combining feedback');
});
