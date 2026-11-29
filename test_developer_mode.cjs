'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const InkTrace = require('./core.js');

const source = fs.readFileSync(require.resolve('./app.js'), 'utf8');
const configuration = source.slice(source.indexOf('  const isDeveloperMode'), source.indexOf('  const CANVAS_SIZE_KEY'));
const functions = [
  ['setBoardLocked', 'clearUploadErrors'],
  ['updateEditorControls', 'renderEditor'],
  ['drawGuides', 'selectCharacter'],
  ['finishStroke', 'finishAllStrokes'],
  ['startStroke', 'recordStrokePoint'],
].map(([start, end]) => source.slice(source.indexOf(`  function ${start}(`), source.indexOf(`  function ${end}(`))).join('\n');

function createScope(search) {
  const elements = new Map();
  function getElement(id) {
    if (!elements.has(id)) {
      elements.set(id, { children: [], setAttribute() {} });
    }
    return elements.get(id);
  }
  const boards = ['regular', 'rough'].map(side => ({
    side,
    fields: InkTrace.boardFields[side],
    pointer: null,
    locked: false,
    element: { toggleAttribute() {} },
    paper: { toggleAttribute() {} },
    canvas: {
      setAttribute() {},
      getBoundingClientRect: () => ({ width: 300, height: 300 }),
    },
    lockMessage: {},
    strokeCount: {},
    guideContext: { setTransform() {}, clearRect() {}, fillText() {} },
    buttons: ['undo', 'clear', 'upload'].map(action => ({ dataset: { action } })),
  }));
  const scope = vm.createContext({
    URLSearchParams,
    window: { location: { search } },
    inkTrace: InkTrace,
    getElement,
    boards,
    activePaper: { title: 'Test', chars: ['x'], drafts: { 0: { strokes: [], roughStrokes: [] } } },
    characterIndex: 0,
    characterListStart: 0,
    characterListIndex: 0,
    uploadingBoard: null,
    getUploadDestination: () => 'owner/repo@main',
    updateCharacterButton() {},
    updateBoardProgress() {},
    showMessage() {},
    drawPendingSamples() {},
    releaseStroke(board) { board.pointer = null; board.line = null; },
    saveCurrentDraft() {},
    fitCanvas() {},
    readPointerPoint: () => ({ x: 10, y: 20, width: 12 }),
    GUIDE_SIZE: 1000,
    GUIDE_BASELINE: 0.75,
    guideFont: () => '100 650px Test',
    shoujinFontLoaded: true,
    InkTraceShoujin: { hasGlyph: () => true },
  });
  scope.characterListPaper = scope.activePaper;
  scope.getCurrentDraft = () => scope.activePaper.drafts[0];
  scope.getBoardStrokes = board => scope.getCurrentDraft()[board.fields.strokes];
  scope.recordStrokePoint = (board, point) => {
    if (!board.line.length) scope.getBoardStrokes(board).push(board.line);
    board.line.push(point);
  };
  vm.runInContext(configuration + functions, scope);
  return scope;
}

for (const search of ['', '?mode=unknown', '?mode=developer', '?other=value&mode=developer']) {
  const scope = createScope(search);
  const developer = search.includes('mode=developer');
  vm.runInContext('updateEditorControls(); drawGuides();', scope);
  assert.equal(scope.boards[1].locked, !developer);
  assert.equal(scope.boards[1].lockMessage.hidden, developer);
  assert.equal(scope.boards[0].guideContext.fillStyle, developer ? '#c0c0c0' : '#e9e9e9');
  assert.equal(scope.boards[1].guideContext.fillStyle, developer ? '#c0c0c0' : '#e9e9e9');
  const started = vm.runInContext('startStroke(boards[1], { pointerId: 1, pointerType: "pen" })', scope);
  assert.equal(started, developer, 'only developer mode can begin with brush ink before regular ink');
  if (developer) {
    vm.runInContext('finishStroke(boards[1]); updateEditorControls();', scope);
    assert.equal(scope.getCurrentDraft().roughStrokes.length, 1);
    assert.equal(scope.boards[1].buttons[2].disabled, true, 'mismatched stroke counts block upload');
    scope.getCurrentDraft().strokes = [[{ x: 10, y: 20, width: 12 }]];
    vm.runInContext('updateEditorControls()', scope);
    assert.equal(scope.boards[1].buttons[2].disabled, false, 'matching stroke counts allow upload');
  }
}

for (const search of ['', '?mode=developer']) {
  const scope = createScope(search);
  const strokes = [[{ x: 10, y: 20, width: 12 }]];
  scope.getCurrentDraft().strokes = strokes;
  scope.getCurrentDraft().uploaded = {
    title: 'Test', filename: 'x.svg', signature: InkTrace.signature(strokes),
    destination: 'owner/repo@main', svgFormat: InkTrace.svgFormat,
  };
  vm.runInContext('updateEditorControls()', scope);
  assert.equal(scope.boards[0].locked, search === '', 'developer mode also permits editing uploaded regular ink');
}

const released = createScope('?mode=developer');
released.getCurrentDraft().releasedStrokeCount = 1;
vm.runInContext('updateEditorControls(); startStroke(boards[1], { pointerId: 1, pointerType: "pen" }); finishStroke(boards[1]);', released);
assert.equal(released.getCurrentDraft().roughStrokes.length, 1, 'rewriting a released brush draft keeps the new ink');
assert.equal(released.getCurrentDraft().releasedStrokeCount, undefined);

console.log('PASS: URL modes, guide colors, free brush input, upload count validation and released-draft rewriting.');
