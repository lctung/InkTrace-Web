(function (root) {
  'use strict';

  function reconcile(remotePapers, builtInPapers) {
    const remaining = new Map(remotePapers.map(paper => [paper.title, paper]));
    const papers = builtInPapers.map(template => {
      const chars = root.InkTrace.characters(template.text);
      const reference = { chars };
      const expected = chars.map((character, index) => ({
        character,
        name: root.InkTrace.filenameAt(reference, index),
      }));
      const remote = remaining.get(template.title) || { regular: [], rough: [] };
      remaining.delete(template.title);
      const paper = { title: template.title, known: true };
      for (const side of ['regular', 'rough']) {
        const files = new Map(remote[side].map(file => [file.name, file]));
        paper[side] = expected.map(slot => {
          const file = files.get(slot.name);
          files.delete(slot.name);
          return { ...slot, ...file, missing: !file };
        });
        // Preserve old or additional uploads without treating them as expected slots.
        paper[side].push(...Array.from(files.values(), file => ({ ...file, extra: true })));
      }
      return paper;
    });
    for (const paper of remaining.values()) {
      papers.push({ ...paper, known: false });
    }
    return papers;
  }

  root.InkTraceGallery = { reconcile };
})(globalThis);
