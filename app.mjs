import {
  TYPES, FONTS, GRID_SIZE, sampleDiagram, arrowGeometry, flowLabelPosition, normalizeItems, reverseFlow,
  centerAttachment, curveControlRegion, pinAttachment, setCurveControl, snapEndpoint, withCurve, removeItems,
  alignShapes, distributeShapes, gridPoint, isDiagramShape, itemsInMarquee, marqueeBox, shortcutKey,
  isStateLoop, isStateMarker, isStateShape, stateLoop, swapTransitionLabelSide,
} from './diagram.mjs';
import { icon } from './icons.mjs';
import { svg, drawItem, drawItems, flowLabelCenter, imageBounds, normalizeFlowLabels, renderPng } from './drawing.mjs';
import { decodeFile, diagramFile, instantiateItems, MAX_FILE_BYTES, selectionFile } from './diagram-file.mjs';

const $ = id => document.getElementById(id);
const canvas = $('canvas');
const drawing = $('drawing');
const overlays = $('overlays');
const curveDebugLayer = svg('g', { 'pointer-events': 'none', 'aria-hidden': 'true' });
canvas.insertBefore(curveDebugLayer, drawing);
const surface = $('surface');
const storageKey = 'diagrammer-document-v1';
const tools = {
  select: { name: 'Select', shortcut: 'V' }, ...TYPES,
  transition: { name: 'Transition', shortcut: 'A' },
  call: { name: 'Call', shortcut: 'A' },
  relationship: { name: 'Relationship', shortcut: 'A' },
};
const notationTools = {
  dfd: ['entity', 'process', 'store', 'flow'],
  sfd: ['state', 'initial', 'final', 'transition'],
  psd: ['module', 'call'],
  class: ['class', 'relationship'],
};
const arrowTools = { flow: 'dfd', transition: 'sfd', call: 'psd', relationship: 'class' };
const callFields = {
  'outgoing-data': 'outgoingData', 'incoming-data': 'incomingData',
  'outgoing-side': 'outgoingSide', 'incoming-side': 'incomingSide',
};
const classFields = { 'class-attributes': 'attributes', 'class-methods': 'methods' };
const relationshipFields = {
  'relationship-type': 'relationship', 'relationship-routing': 'routing',
  'from-multiplicity': 'fromMultiplicity', 'to-multiplicity': 'toMultiplicity',
  'from-role': 'fromRole', 'to-role': 'toRole', 'reading-direction': 'readingDirection',
  'association-class': 'associationClass',
};
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

let state = load();
let selected = new Set();
let activeTool = 'select';
let pending = null;
let pendingInsert = null;
let previousPaste = null;
let pointerOnCanvas = null;
let drag = null;
let lastClick = null;
let past = [];
let future = [];
let editingField = null;
let spaceDown = false;
let toastTimer;
let zoom = 1;
let center = { x: 0, y: 0 };
let followFit = true;
let curveDebug = false;

window.diagrammerDebug = (enabled = true) => {
  curveDebug = enabled === true;
  paintCurveDebug();
  return curveDebug;
};

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && Array.isArray(saved.items) && Number.isFinite(saved.stroke)) {
      return { ...saved, items: normalizeFlowLabels(normalizeItems(saved.items, saved.stroke), saved.stroke) };
    }
  } catch { /* Use the example when local storage is unavailable. */ }
  return sampleDiagram();
}

function save() {
  const indicator = $('save-status');
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    indicator.textContent = 'Saved locally';
    indicator.parentElement.classList.remove('unavailable');
  } catch {
    indicator.textContent = 'Local save unavailable';
    indicator.parentElement.classList.add('unavailable');
  }
}

for (const slot of document.querySelectorAll('[data-icon]')) slot.innerHTML = icon(slot.dataset.icon);
for (const slot of document.querySelectorAll('[data-icon-prefix]')) {
  slot.insertAdjacentHTML('afterbegin', icon(slot.dataset.iconPrefix));
}
for (const [kind, details] of Object.entries(tools)) {
  const button = document.createElement('button');
  button.className = 'tool';
  button.dataset.tool = kind;
  button.title = details.name + ' (' + details.shortcut + ')';
  button.setAttribute('aria-label', details.name);
  button.innerHTML = icon(kind) + '<span>' + details.name + '</span><kbd>' + details.shortcut + '</kbd>';
  button.addEventListener('click', () => {
    setTool(kind);
    canvas.focus({ preventScroll: true });
  });
  const group = Object.keys(notationTools).find(notation => notationTools[notation].includes(kind));
  $(group ? group + '-symbols' : kind + '-tool').append(button);
}
for (const font of Object.keys(FONTS)) $('font').add(new Option(font));

function openNotationTools() {
  const group = Object.keys(notationTools).find(notation => $(notation + '-tools').open);
  return notationTools[group] ?? [];
}

for (const section of document.querySelectorAll('.notation-tools')) {
  section.addEventListener('toggle', () => {
    if (activeTool !== 'select' && activeTool !== 'text' && !openNotationTools().includes(activeTool)) setTool('select');
  });
}

function itemById(id) {
  return state.items.find(item => item.id === id);
}

function onlySelected() {
  return selected.size === 1 ? itemById(selected.values().next().value) : null;
}

function remember(previous) {
  past.push(previous);
  if (past.length > 80) past.shift();
  future.length = 0;
}

function update(next, field = null) {
  if (field === null || editingField !== field) remember(state);
  editingField = field;
  state = next;
  save();
  paint();
}

function updateItem(item, change, field = null) {
  if (!item) return;
  const edited = typeof change === 'function' ? change(item) : { ...item, ...change };
  if (edited === item || Object.keys(edited).every(key => edited[key] === item[key])) return;
  update({ ...state, items: state.items.map(entry => entry.id === item.id ? edited : entry) }, field);
}

function history(source, destination) {
  if (!source.length || drag) return;
  destination.push(state);
  state = source.pop();
  selected = new Set([...selected].filter(itemById));
  editingField = null;
  pending = null;
  pendingInsert = null;
  save();
  paint();
}

function setTool(kind) {
  activeTool = kind;
  pending = null;
  pendingInsert = null;
  editingField = null;
  paint();
}

function keepValue(id, value) {
  if (document.activeElement !== $(id)) $(id).value = value;
}

function paint() {
  paintCanvas();
  keepValue('title', state.title);
  $('thickness').value = state.stroke;
  $('thickness-value').value = state.stroke + ' px';
  $('stroke-preview').style.height = state.stroke + 'px';

  const flows = state.items.filter(item => item.kind === 'flow').length;
  const shapes = state.items.length - flows;
  $('counts').textContent = shapes + (shapes === 1 ? ' object' : ' objects') + ' · ' +
    flows + (flows === 1 ? ' flow' : ' flows');
  $('empty').hidden = state.items.length > 0 || activeTool !== 'select';
  $('copy').disabled = $('download').disabled = !exportItems().length;
  $('save-selection').disabled = !selected.size;
  $('copy').querySelector('span').textContent = selected.size ? 'Copy selection' : 'Copy diagram';
  $('undo').disabled = past.length === 0;
  $('redo').disabled = future.length === 0;
  $('fit').disabled = state.items.length === 0;
  surface.classList.toggle('placing', activeTool !== 'select' || Boolean(pendingInsert));
  for (const button of document.querySelectorAll('[data-tool]')) {
    const active = button.dataset.tool === activeTool;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active);
  }
  paintTip();
  paintSelection();
}

function paintTip() {
  const item = onlySelected();
  let tip = 'Drag empty canvas to select multiple elements';
  if (activeTool === 'call') {
    tip = pending ? 'Click the called module.' : 'Click the calling module.';
  } else if (activeTool === 'relationship') {
    tip = pending ? 'Click the second class, or click the same class for a loop.' : 'Click the first class.';
  } else if (activeTool === 'flow' || activeTool === 'transition') {
    tip = pending ? 'Click where the arrow should end.' : 'Click where the arrow should start.';
    if (pending && activeTool === 'transition' && itemById(pending.from.node)?.kind === 'state') {
      tip = 'Click where the transition should end. Click the same state for a self-loop.';
    }
  }
  else if (activeTool !== 'select') tip = 'Click the canvas to place ' + tools[activeTool].name.toLowerCase() + '.';
  else if (item?.kind === 'flow') {
    tip = item.notation === 'class' ? 'Set the relationship type and endpoint multiplicities in Properties.'
      : item.notation === 'psd' ? 'Enter outgoing or incoming data in Properties to show its arrow.' : item.control
      ? 'Drag the square to bend or a round handle to move an attachment.'
      : 'Drag the label or a round handle to move an attachment.';
    if (item.control && (item.from.anchor || item.to.anchor) && arrowGeometry(item, state.items, state.stroke).manualPortsAdjusted) {
      tip = 'The pinned positions cannot form a 120° curve here. Drag an endpoint to adjust it.';
    }
  }
  else if (!state.items.length) tip = 'Pick a tool to begin.';
  else if (item && isDiagramShape(item) && !isStateMarker(item)) tip = 'Shift-click to select more shapes · Double-click to edit a label';
  if (pendingInsert) tip = 'Click the canvas to place the imported elements.';
  if (activeTool !== 'select' || pendingInsert) tip += ' <kbd>Esc</kbd> to cancel';
  $('tip').innerHTML = tip;
}

function paintSelection() {
  const item = onlySelected();
  const shapeCount = state.items.filter(entry => selected.has(entry.id) && isDiagramShape(entry)).length;
  $('selection-fields').hidden = !selected.size;
  $('selection-empty').hidden = Boolean(selected.size);
  $('single-fields').hidden = !item;
  $('arrange').hidden = shapeCount < 2;
  $('distribute').hidden = shapeCount < 3;
  if (!selected.size) return;
  const programCall = item?.notation === 'psd';
  const relationship = item?.notation === 'class';
  const kind = relationship ? 'relationship' : programCall ? 'call' : item?.notation === 'sfd' ? 'transition' : item?.kind;
  $('selection-name').textContent = item ? tools[kind].name : selected.size + ' objects selected';
  $('selection-icon').innerHTML = icon(kind ?? 'shapes');
  if (!item) return;
  keepValue('label', item.label);
  $('label-caption').textContent = item.kind === 'class' ? 'Class name' : relationship ? 'Relationship name' : 'Label';
  $('font').value = item.font;
  keepValue('font-size', item.size);
  $('label-fields').hidden = isStateMarker(item);
  $('element-label').hidden = programCall;
  $('dimensions').hidden = item.kind === 'flow' || item.kind === 'text' || isStateMarker(item);
  $('flow-fields').hidden = item.kind !== 'flow' || programCall || relationship;
  $('call-fields').hidden = !programCall;
  $('class-fields').hidden = item.kind !== 'class';
  $('relationship-fields').hidden = !relationship;
  if (item.kind === 'class') {
    for (const [id, field] of Object.entries(classFields)) keepValue(id, item[field] ?? '');
  }
  if (relationship) {
    const choices = state.items.filter(node => node.kind === 'class' && node.id !== item.from.node && node.id !== item.to.node);
    $('association-class').replaceChildren(new Option('None', ''),
      ...choices.map(node => new Option(node.label.trim() || 'Unnamed class', node.id)));
    $('association-class').value = item.associationClass ?? '';
    for (const [id, field] of Object.entries(relationshipFields)) keepValue(id, item[field] ?? '');
  }
  if (programCall) {
    for (const [id, field] of Object.entries(callFields)) keepValue(id, item[field] ?? '');
  }
  if (item.kind === 'flow') {
    $('straight').disabled = Boolean(isStateLoop(item));
    $('transition-label-actions').hidden = item.notation !== 'sfd' || !item.label.trim();
    $('rotate-label').setAttribute('aria-pressed', Boolean(item.labelUpsideDown));
    $('reset-label').hidden = !item.label || !(item.labelPosition || item.labelOffset || item.labelOpposite || item.labelUpsideDown);
    for (const [id, active] of [['straight', !item.control], ['curve', Boolean(item.control)]]) {
      $(id).classList.toggle('active', active);
      $(id).setAttribute('aria-pressed', active);
    }
  } else if (item.kind !== 'text') {
    keepValue('width', Math.round(item.w));
    keepValue('height', Math.round(item.h));
  }
}

function paintCurveDebug() {
  curveDebugLayer.replaceChildren();
  if (!curveDebug || activeTool !== 'select') return;
  const item = onlySelected();
  if (item?.kind !== 'flow' || !item.control) return;
  const { x, y, width, height } = canvas.viewBox.baseVal;
  if (!width || !height) return;
  // Keep the outline at the viewport edges just offscreen.
  const margin = 2 / zoom;
  const points = curveControlRegion(item, state.items, state.stroke, {
    x: x - margin, y: y - margin, width: width + 2 * margin, height: height + 2 * margin,
  });
  if (!points.length) return;
  curveDebugLayer.append(svg('polygon', {
    points: points.map(point => point.x + ',' + point.y).join(' '),
    fill: '#7057e5', 'fill-opacity': 0.14, stroke: '#7057e5',
    'stroke-width': 1 / zoom, 'stroke-dasharray': 5 / zoom + ' ' + 4 / zoom,
    'data-curve-debug': '',
  }));
}

function paintCanvas() {
  paintCurveDebug();
  drawItems(drawing, state, state.items, selected, true, zoom);
  overlays.replaceChildren();
  const item = onlySelected();
  if (drag?.type === 'marquee' && drag.box) {
    overlays.append(svg('rect', {
      ...drag.box, class: 'marquee', 'stroke-width': 1 / zoom, 'pointer-events': 'none',
    }));
  } else if (activeTool === 'select' && item?.kind === 'flow') {
    if (drag?.moved && drag.type === 'handle' && drag.handle !== 'control') {
      const endpoint = item[drag.handle];
      if (endpoint.node) drawing.querySelector('[data-item="' + CSS.escape(endpoint.node) + '"]')?.classList.add('snap-target');
      const target = endpoint.auto && itemById(endpoint.node);
      if (target) overlays.append(svg('circle', {
        cx: target.x, cy: target.y, r: 6 / zoom, fill: 'white', stroke: '#7057e5',
        'stroke-width': 1.5 / zoom, 'pointer-events': 'none',
      }));
    }
    const g = arrowGeometry(item, state.items, state.stroke);
    if (g.junction) overlays.append(svg('rect', {
      x: g.junction.x - 5 / zoom, y: g.junction.y - 5 / zoom,
      width: 10 / zoom, height: 10 / zoom, rx: 2 / zoom,
      fill: '#7057e5', stroke: 'white', 'stroke-width': 1.5 / zoom, 'data-handle': 'junction',
    }, svg('title', {}, 'Drag the shared junction')));
    if (g.control) {
      overlays.append(svg('path', {
        d: 'M ' + g.start.x + ' ' + g.start.y + ' L ' + g.control.x + ' ' + g.control.y + ' L ' + g.end.x + ' ' + g.end.y,
        fill: 'none', stroke: '#967fe8', 'stroke-width': 1 / zoom,
        'stroke-dasharray': 4 / zoom + ' ' + 4 / zoom, 'pointer-events': 'none',
      }));
      overlays.append(svg('rect', {
        x: g.control.x - 5 / zoom, y: g.control.y - 5 / zoom,
        width: 10 / zoom, height: 10 / zoom, rx: 2 / zoom,
        fill: '#7057e5', stroke: 'white', 'stroke-width': 1.5 / zoom, 'data-handle': 'control',
      }, svg('title', {}, 'Drag to bend the arrow')));
    }
    for (const [key, point] of [['from', g.start], ['to', g.end]]) {
      const attached = Boolean(item[key].node);
      const target = itemById(item[key].node);
      overlays.append(svg('g', { 'data-handle': key, 'data-attached': attached },
        svg('title', {}, target && isStateMarker(target)
          ? 'This dot attaches automatically. Drag away to detach.'
          : 'Drop near the center for automatic attachment, or along an edge to pin it'),
        svg('circle', { cx: point.x, cy: point.y, r: 10 / zoom, fill: 'transparent' }),
        svg('circle', {
          cx: point.x, cy: point.y, r: 5 / zoom, fill: attached ? '#7057e5' : 'white',
          stroke: '#7057e5', 'stroke-width': 1.5 / zoom,
        }),
      ));
    }
  }
  if (pending) {
    const preview = drawItem({ ...pending, label: '' }, state, true);
    preview.setAttribute('opacity', '0.6');
    preview.setAttribute('pointer-events', 'none');
    overlays.append(preview);
  }
}

function setViewport() {
  const w = surface.clientWidth / zoom;
  const h = surface.clientHeight / zoom;
  if (!w || !h) return;
  canvas.setAttribute('viewBox', [center.x - w / 2, center.y - h / 2, w, h].join(' '));
  if (curveDebug) paintCurveDebug();
  const gap = GRID_SIZE * zoom;
  surface.style.backgroundSize = gap + 'px ' + gap + 'px';
  surface.style.backgroundPosition = (surface.clientWidth / 2 - center.x * zoom - gap / 2) + 'px ' +
    (surface.clientHeight / 2 - center.y * zoom - gap / 2) + 'px';
  $('zoom-reset').textContent = Math.round(zoom * 100) + '%';
  $('zoom-out').disabled = zoom <= 0.2;
  $('zoom-in').disabled = zoom >= 3;
}

function zoomTo(factor, anchor = null, keepFit = false) {
  followFit = keepFit;
  const next = clamp(factor, 0.2, 3);
  if (anchor) {
    center = {
      x: anchor.x + (center.x - anchor.x) * zoom / next,
      y: anchor.y + (center.y - anchor.y) * zoom / next,
    };
  }
  zoom = next;
  setViewport();
  paintCanvas();
}

function fitDiagram() {
  const visible = state.items.filter(item => item.kind !== 'text' || item.label);
  if (!visible.length) {
    center = { x: 0, y: 0 };
    zoomTo(1, null, true);
    return;
  }
  const box = imageBounds(state, visible);
  const margin = surface.clientWidth < 600 ? 34 : 100;
  center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  zoomTo(Math.min((surface.clientWidth - margin) / Math.max(box.width, 1),
    (surface.clientHeight - margin) / Math.max(box.height, 1), 1.25), null, true);
}

function location(event) {
  const matrix = canvas.getScreenCTM();
  return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
}

function sameEndpoint(a, b) {
  return a.node || b.node ? a.node === b.node : Math.hypot(a.x - b.x, a.y - b.y) < 8 / zoom;
}

const attachmentFilter = notation => {
  if (notation === 'sfd') return isStateShape;
  if (notation === 'psd') return item => item.kind === 'module';
  if (notation === 'class') return item => item.kind === 'class';
  return item => isDiagramShape(item) && !isStateShape(item) && item.kind !== 'module' && item.kind !== 'class';
};

function newArrowEndpoint(point, notation) {
  const endpoint = snapEndpoint(point, state.items, 0, undefined, attachmentFilter(notation));
  const node = endpoint.node && itemById(endpoint.node);
  return node && notation !== 'psd' && !isStateMarker(node)
    ? centerAttachment(node, point, 9 / zoom) ?? endpoint : endpoint;
}

function completeTransition(flow) {
  if (!isStateLoop(flow)) return flow;
  const defaults = stateLoop(flow.from.node);
  return { ...flow, from: flow.from.anchor ? flow.from : defaults.from,
    to: flow.to.anchor ? flow.to : defaults.to, control: flow.control ?? defaults.control };
}

function moveEndpoint(point, flow, handle, snapshot) {
  const other = handle === 'from' ? flow.to : flow.from;
  const accept = attachmentFilter(flow.notation);
  const otherKind = snapshot.items.find(item => item.id === other.node)?.kind;
  const canLoop = (flow.notation === 'sfd' && otherKind === 'state') ||
    (flow.notation === 'class' && otherKind === 'class');
  if (!canLoop && sameEndpoint(snapEndpoint(point, snapshot.items, 0, undefined, accept), other)) return flow;
  const target = snapEndpoint(point, snapshot.items, 14 / zoom, canLoop ? undefined : other.node, accept);
  if (sameEndpoint(target, other) && (!canLoop || !target.node)) return flow;
  const endpoint = target.node
    ? pinAttachment(snapshot.items.find(item => item.id === target.node), point, 9 / zoom)
    : target;
  const original = flow[handle];
  if (original.node === endpoint.node &&
      (endpoint.node
        ? original.auto === endpoint.auto && original.side === endpoint.side &&
          original.anchor?.side === endpoint.anchor?.side && original.anchor?.offset === endpoint.anchor?.offset &&
          original.anchor?.angle === endpoint.anchor?.angle
        : original.x === endpoint.x && original.y === endpoint.y)) return flow;
  const updated = completeTransition({ ...flow, [handle]: endpoint });
  if (updated.associationClass && updated.associationClass === endpoint.node) delete updated.associationClass;
  if (updated.control && updated.from.anchor && updated.to.anchor) {
    const { start, end, manualPortsAdjusted } = arrowGeometry(updated, snapshot.items, snapshot.stroke);
    if (manualPortsAdjusted || (isStateLoop(updated) && Math.hypot(start.x - end.x, start.y - end.y) < 8 / zoom)) return null;
  }
  return updated;
}

function appendItem(kind, props) {
  const item = { id: crypto.randomUUID(), kind, label: '', font: 'Arial', size: 16, ...props };
  selected = new Set([item.id]);
  activeTool = 'select';
  pending = null;
  update({ ...state, items: [...state.items, item] });
  if (kind === 'text') focusLabel();
}

function insertItems(items, offset) {
  const copies = instantiateItems(items, offset);
  selected = new Set(copies.map(item => item.id));
  pendingInsert = null;
  activeTool = 'select';
  update({ ...state, items: [...state.items, ...copies] });
}

function focusLabel() {
  const item = onlySelected();
  if (item?.notation === 'psd') {
    $('outgoing-data').focus();
    return;
  }
  if (isStateMarker(item ?? {})) return;
  $('label').focus();
  $('label').select();
}

function beginDrag(event, type, extra = {}) {
  drag = {
    type, snapshot: state, moved: false, pointerId: event.pointerId,
    screenX: event.clientX, screenY: event.clientY, center: { ...center }, ...extra,
  };
  canvas.setPointerCapture(event.pointerId);
}

function trackPointer(event) {
  if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
    pointerOnCanvas = { clientX: event.clientX, clientY: event.clientY };
  }
}

canvas.addEventListener('pointerenter', trackPointer);
canvas.addEventListener('pointerleave', () => { pointerOnCanvas = null; });

canvas.addEventListener('pointerdown', event => {
  if (drag || (event.button !== 0 && event.button !== 1)) return;
  trackPointer(event);
  canvas.focus({ preventScroll: true });
  event.preventDefault();
  editingField = null;
  const point = location(event);
  if (spaceDown || event.button === 1 || event.altKey) {
    lastClick = null;
    beginDrag(event, 'pan');
    return;
  }
  if (pendingInsert) {
    const target = $('snap-to-grid').checked ? gridPoint(point) : point;
    const { items, anchor } = pendingInsert;
    insertItems(items, { x: target.x - anchor.x, y: target.y - anchor.y });
    return;
  }
  const item = itemById(event.target.closest('[data-item]')?.dataset.item);
  const handle = event.target.closest('[data-handle]')?.dataset.handle;
  if (Object.hasOwn(arrowTools, activeTool)) {
    const notation = activeTool === 'flow' ? undefined : arrowTools[activeTool];
    const target = newArrowEndpoint(point, notation);
    if ((notation === 'psd' || notation === 'class') && !target.node) return;
    if (!pending) {
      pending = { kind: 'flow', notation, from: target, to: target };
      paint();
    } else if (notation === 'sfd' && pending.from.node === target.node && itemById(target.node)?.kind === 'state') {
      appendItem('flow', { notation, ...stateLoop(target.node), size: 14 });
    } else if (notation === 'class' || !sameEndpoint(pending.from, target)) {
      appendItem('flow', { notation, from: pending.from, to: target, control: null, size: 14 });
    }
    return;
  }
  if (activeTool !== 'select') {
    const dimensions = TYPES[activeTool];
    const position = $('snap-to-grid').checked ? gridPoint(point) : { x: point.x, y: point.y };
    appendItem(activeTool, { ...position, w: dimensions.w, h: dimensions.h });
    return;
  }
  if (handle && onlySelected()) {
    lastClick = null;
    if (handle === 'junction') {
      beginDrag(event, 'junction', { junction: arrowGeometry(onlySelected(), state.items, state.stroke).junction });
    } else {
      beginDrag(event, 'handle', { handle, id: onlySelected().id });
    }
    return;
  }
  if (!item) {
    lastClick = null;
    const bounds = new Map([...drawing.children].map(element => [element.dataset.item, element.getBBox()]));
    beginDrag(event, 'marquee', { start: point, bounds, previousSelection: selected, extend: event.shiftKey });
    return;
  }
  if (event.shiftKey) {
    if (selected.has(item.id)) selected.delete(item.id);
    else selected.add(item.id);
  } else if (!selected.has(item.id)) selected = new Set([item.id]);
  const click = { id: item.id, time: event.timeStamp, x: event.clientX, y: event.clientY };
  const doubleClick = !event.shiftKey && lastClick?.id === click.id &&
    click.time - lastClick.time < 480 && Math.hypot(click.x - lastClick.x, click.y - lastClick.y) < 7;
  if (doubleClick) {
    lastClick = null;
    selected = new Set([item.id]);
    paint();
    focusLabel();
    return;
  }
  lastClick = event.shiftKey ? null : click;
  if (!event.shiftKey && event.target.closest('[data-flow-label]')) {
    const geometry = arrowGeometry(item, state.items, state.stroke);
    beginDrag(event, 'label', { id: item.id, geometry, labelCenter: flowLabelCenter(item, geometry, state.stroke) });
  } else if (!event.shiftKey && (item.kind !== 'flow' || (!item.from.node && !item.to.node))) {
    beginDrag(event, 'move', { anchor: item.kind === 'flow' ? null : item });
  }
  paint();
});

canvas.addEventListener('pointermove', event => {
  if (drag && drag.pointerId !== event.pointerId) return;
  trackPointer(event);
  const point = location(event);
  if (!drag) {
    if (pending) {
      const target = newArrowEndpoint(point, pending.notation);
      pending = { kind: 'flow', notation: pending.notation, from: pending.from, to: target };
      if (isStateLoop(pending) && itemById(target.node)?.kind === 'state') pending.control = stateLoop(target.node).control;
      paintCanvas();
    }
    return;
  }
  const dx = event.clientX - drag.screenX;
  const dy = event.clientY - drag.screenY;
  if (!drag.moved && Math.hypot(dx, dy) < 3) return;
  drag.moved = true;
  lastClick = null;
  if (drag.type === 'pan') {
    followFit = false;
    center = { x: drag.center.x - dx / zoom, y: drag.center.y - dy / zoom };
    setViewport();
    return;
  }
  if (drag.type === 'marquee') {
    drag.box = marqueeBox(drag.start, point);
    selected = itemsInMarquee(drag.box, drag.bounds, drag.extend ? drag.previousSelection : []);
    paint();
    return;
  }
  let offsetX = dx / zoom;
  let offsetY = dy / zoom;
  if (drag.anchor && $('snap-to-grid').checked) {
    const { x, y } = drag.anchor;
    const snapped = gridPoint({ x: x + offsetX, y: y + offsetY });
    offsetX = snapped.x - x;
    offsetY = snapped.y - y;
    if (!offsetX && !offsetY) {
      state = drag.snapshot;
      paintCanvas();
      return;
    }
  }
  const move = p => ({ x: p.x + offsetX, y: p.y + offsetY });
  const items = drag.snapshot.items.map(item => {
    if (drag.type === 'junction') {
      const { axis, direction, origin, ids } = drag.junction;
      return ids.includes(item.id) ? { ...item, junctionOffset: Math.max(0, (point[axis] - origin) * direction) } : item;
    }
    if (drag.type === 'label') {
      return item.id === drag.id
        ? { ...item, labelOffset: null, labelPosition: flowLabelPosition(drag.geometry, move(drag.labelCenter)) } : item;
    }
    if (drag.type === 'handle') {
      if (item.id !== drag.id) return item;
      if (drag.handle === 'control') return setCurveControl(item, drag.snapshot.items, point, state.stroke);
      return moveEndpoint(point, item, drag.handle, drag.snapshot) ?? item;
    }
    if (!selected.has(item.id)) return item;
    if (item.kind !== 'flow') return { ...item, ...move(item) };
    if (item.from.node || item.to.node) return item;
    return { ...item, from: move(item.from), to: move(item.to) };
  });
  state = { ...drag.snapshot, items };
  paintCanvas();
});

function finishDrag(event, canceled = false) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const { moved, snapshot, type, handle, id, previousSelection, extend, start, bounds } = drag;
  drag = null;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  if (type === 'marquee') {
    if (canceled) selected = previousSelection;
    else if (moved) selected = itemsInMarquee(marqueeBox(start, location(event)), bounds, extend ? previousSelection : []);
    else if (!extend) selected = new Set();
  } else if (moved && type !== 'pan') {
    if (canceled) state = snapshot;
    else {
      if (type === 'handle' && handle !== 'control') {
        const original = snapshot.items.find(entry => entry.id === id);
        const updated = moveEndpoint(location(event), original, handle, snapshot);
        if (!updated) toast('These attachment points cannot form a 120° curve. Try a different edge.');
        state = !updated || updated === original ? snapshot
          : { ...snapshot, items: snapshot.items.map(entry => entry === original ? updated : entry) };
      }
      if (state !== snapshot) {
        remember(snapshot);
        save();
      }
    }
  }
  paint();
}

canvas.addEventListener('pointerup', event => finishDrag(event));
canvas.addEventListener('pointercancel', event => finishDrag(event, true));
canvas.addEventListener('wheel', event => {
  event.preventDefault();
  if (drag) return;
  if (event.ctrlKey || event.metaKey) zoomTo(zoom * Math.exp(-event.deltaY / 180), location(event));
  else {
    followFit = false;
    const scale = [1, 16, surface.clientHeight][event.deltaMode] ?? 1;
    center = { x: center.x + event.deltaX * scale / zoom, y: center.y + event.deltaY * scale / zoom };
    setViewport();
  }
}, { passive: false });

function deleteSelected() {
  if (!selected.size) return;
  const items = removeItems(state.items, selected);
  selected = new Set();
  update({ ...state, items });
}

$('new').addEventListener('click', () => {
  selected = new Set();
  activeTool = 'select';
  pending = null;
  pendingInsert = null;
  center = { x: 0, y: 0 };
  zoom = 1;
  followFit = true;
  setViewport();
  update({ title: '', stroke: state.stroke, items: [] });
  $('title').focus();
});
$('undo').addEventListener('click', () => history(past, future));
$('redo').addEventListener('click', () => history(future, past));
$('zoom-in').addEventListener('click', () => zoomTo(zoom * 1.2));
$('zoom-out').addEventListener('click', () => zoomTo(zoom / 1.2));
$('zoom-reset').addEventListener('click', () => { center = { x: 0, y: 0 }; zoomTo(1); });
$('fit').addEventListener('click', fitDiagram);
$('remove').addEventListener('click', deleteSelected);
$('snap-to-grid').addEventListener('change', event => surface.classList.toggle('snapping', event.target.checked));
$('align').addEventListener('change', event => {
  const [axis, anchor] = event.target.value.split(':');
  const items = alignShapes(state.items, selected, axis, anchor);
  event.target.selectedIndex = 0;
  if (items !== state.items) update({ ...state, items });
  canvas.focus({ preventScroll: true });
});
for (const button of document.querySelectorAll('[data-space]')) {
  button.addEventListener('click', () => {
    const items = distributeShapes(state.items, selected, button.dataset.space);
    if (items !== state.items) update({ ...state, items });
  });
}
$('straight').addEventListener('click', () => updateItem(onlySelected(), item => withCurve(item, false, state.items, state.stroke)));
$('curve').addEventListener('click', () => updateItem(onlySelected(), item => withCurve(item, true, state.items, state.stroke)));
$('reverse').addEventListener('click', () => updateItem(onlySelected(), item => reverseFlow(item, state.items)));
$('swap-label-side').addEventListener('click', () => updateItem(onlySelected(), swapTransitionLabelSide));
$('rotate-label').addEventListener('click', () => updateItem(onlySelected(), item => ({
  ...item, labelUpsideDown: !item.labelUpsideDown,
})));
$('reset-label').addEventListener('click', () => updateItem(onlySelected(), {
  labelOffset: null, labelPosition: null, labelOpposite: null, labelUpsideDown: null,
}));
for (const [id, field] of Object.entries({ ...callFields, ...classFields, ...relationshipFields })) {
  const input = $(id);
  const text = input.tagName !== 'SELECT';
  input.addEventListener(text ? 'input' : 'change', () => {
    const item = onlySelected();
    if (item) updateItem(item, { [field]: input.value }, text ? id : null);
  });
  if (text) input.addEventListener('blur', () => { editingField = null; });
}
$('font').addEventListener('change', event => {
  updateItem(onlySelected(), { font: event.target.value });
  canvas.focus({ preventScroll: true });
});

for (const [id, prop] of [['title', 'title'], ['thickness', 'stroke'], ['label', 'label']]) {
  $(id).addEventListener('input', event => {
    const value = id === 'thickness' ? event.target.valueAsNumber : event.target.value;
    if (id === 'label') updateItem(onlySelected(), { label: value }, id);
    else if (state[prop] !== value) update({ ...state, [prop]: value }, id);
  });
  $(id).addEventListener('blur', () => { editingField = null; });
}
$('thickness').addEventListener('change', () => { editingField = null; });

for (const [id, prop] of [['font-size', 'size'], ['width', 'w'], ['height', 'h']]) {
  $(id).addEventListener('change', event => {
    const item = onlySelected();
    if (!item) return;
    const input = event.target;
    const numeric = input.valueAsNumber;
    const value = Number.isFinite(numeric) ? clamp(numeric, Number(input.min), Number(input.max)) : item[prop];
    input.value = value;
    updateItem(item, { [prop]: value });
  });
}

function toast(message, success = false) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren();
  if (success) $('toast').innerHTML = icon('check');
  $('toast').append(document.createTextNode(message));
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3600);
}

function exportItems() {
  return state.items.filter(item => (!selected.size || selected.has(item.id)) &&
    (item.kind !== 'text' || item.label.trim()));
}

function downloadFile(blob, extension, suffix = '') {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const name = state.title.trim().replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-|-$/g, '') || 'diagram';
  link.download = name + suffix + '.' + extension;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadJson(selection) {
  if (selection && !selected.size) return;
  const file = selection ? selectionFile(state, selected) : diagramFile(state);
  downloadFile(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }), 'json', selection ? '-selection' : '');
  $('files').open = false;
}

function chooseJson(mode) {
  const input = $('json-file');
  input.dataset.mode = mode;
  input.value = '';
  $('files').open = false;
  input.click();
}

$('save-json').addEventListener('click', () => downloadJson(false));
$('save-selection').addEventListener('click', () => downloadJson(true));
$('open-json').addEventListener('click', () => chooseJson('open'));
$('insert-json').addEventListener('click', () => chooseJson('insert'));
$('json-file').addEventListener('change', async event => {
  const input = event.target;
  const file = input.files[0];
  const mode = input.dataset.mode;
  if (!file) return;
  try {
    if (file.size > MAX_FILE_BYTES) throw new Error('The diagram file is too large.');
    const decoded = decodeFile(await file.text());
    if (mode === 'open') {
      if (decoded.type !== 'diagram') throw new Error('Use Import and place for a shape set.');
      selected = new Set();
      setTool('select');
      update({ ...decoded.diagram, items: normalizeFlowLabels(decoded.diagram.items, decoded.diagram.stroke) });
      fitDiagram();
    } else {
      const items = normalizeFlowLabels(decoded.diagram?.items ?? decoded.items, decoded.diagram?.stroke ?? state.stroke);
      if (!items.length) throw new Error('The file has no elements to place.');
      const bounds = imageBounds({ ...state, items }, items);
      setTool('select');
      pendingInsert = { items, anchor: { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } };
      paint();
    }
    canvas.focus({ preventScroll: true });
  } catch (error) {
    toast(error.message);
  }
});

async function copyImage() {
  const items = exportItems();
  if (!items.length) {
    toast('Add a shape or label to copy.');
    return;
  }
  if (!navigator.clipboard?.write || !globalThis.ClipboardItem) {
    toast('Clipboard unavailable. Use PNG to download.');
    return;
  }
  try {
    // Keep the write in the click or key activation, including in Safari.
    const png = renderPng(state, items);
    await Promise.all([navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]), png]);
    toast(selected.size ? 'Selection copied as PNG.' : 'Diagram copied as PNG.', true);
  } catch {
    toast('Clipboard write failed. Use PNG to download.');
  }
}

async function downloadDiagram() {
  const items = exportItems();
  if (!items.length) return;
  try {
    downloadFile(await renderPng(state, items), 'png');
    toast('PNG downloaded.', true);
  } catch {
    toast('Could not create the PNG.');
  }
}

$('copy').addEventListener('click', copyImage);
$('download').addEventListener('click', downloadDiagram);

function isTextEditor(target) {
  return target instanceof Element &&
    (target.isContentEditable || target.closest('textarea, input:not([type=range]):not([type=checkbox]):not([type=file])'));
}

document.addEventListener('copy', event => {
  if (drag || !selected.size || !event.clipboardData || isTextEditor(event.target) ||
    document.getSelection()?.toString()) return;
  event.clipboardData.setData('text/plain', JSON.stringify(selectionFile(state, selected)));
  event.preventDefault();
  previousPaste = null;
  toast('Diagram elements copied.', true);
});

document.addEventListener('paste', event => {
  if (drag || isTextEditor(event.target)) return;
  const text = event.clipboardData?.getData('text/plain')?.trim();
  if (!text?.startsWith('{')) return;
  let file;
  try { file = decodeFile(text); } catch { return; }
  if (file.type !== 'selection') return;
  event.preventDefault();
  const items = normalizeFlowLabels(file.items, state.stroke);
  const rect = canvas.getBoundingClientRect();
  const cursor = pointerOnCanvas;
  const point = cursor && cursor.clientX >= rect.left && cursor.clientX <= rect.right &&
    cursor.clientY >= rect.top && cursor.clientY <= rect.bottom ? location(cursor) : null;
  const target = point && $('snap-to-grid').checked ? gridPoint(point) : point;
  const last = previousPaste?.target;
  const sameTarget = (!target && !last) || (target && last && Math.hypot(target.x - last.x, target.y - last.y) < 1);
  const count = previousPaste?.text === text && sameTarget ? previousPaste.count + 1 : 1;
  const bounds = imageBounds({ ...state, items }, items);
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  const gap = count * GRID_SIZE;
  const visible = Math.abs(x + gap - center.x) < surface.clientWidth / zoom / 2 &&
    Math.abs(y + gap - center.y) < surface.clientHeight / zoom / 2;
  if (target) {
    const shift = (count - 1) * GRID_SIZE;
    insertItems(items, { x: target.x - x + shift, y: target.y - y + shift });
  } else {
    insertItems(items, visible ? { x: gap, y: gap } : { x: center.x - x, y: center.y - y });
  }
  previousPaste = { text, target, count: target || visible ? count : 0 };
  canvas.focus({ preventScroll: true });
  toast('Diagram elements pasted.', true);
});

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing) return;
  const textEditor = isTextEditor(event.target);
  if (event.key === 'Escape') {
    if (event.target.closest('select')) return;
    event.preventDefault();
    if (drag) finishDrag({ pointerId: drag.pointerId }, true);
    else if (!textEditor) {
      if (!pending && !pendingInsert && activeTool === 'select') selected = new Set();
      setTool('select');
    }
    canvas.focus({ preventScroll: true });
    return;
  }
  if (textEditor || event.target.closest('select') || event.altKey) return;
  const key = shortcutKey(event);
  const modifier = event.metaKey || event.ctrlKey;
  if (modifier && (key === 'z' || key === 'y')) {
    event.preventDefault();
    if (key === 'y' || event.shiftKey) history(future, past);
    else history(past, future);
  } else if (modifier && key === 'a') {
    event.preventDefault();
    selected = new Set(state.items.map(item => item.id));
    setTool('select');
  } else if (!modifier) {
    if (key === 'delete' || key === 'backspace') {
      event.preventDefault();
      deleteSelected();
    } else if (key === 'enter' && onlySelected() && document.activeElement === canvas) {
      event.preventDefault();
      focusLabel();
    } else if (event.code === 'Space' && document.activeElement === canvas) {
      event.preventDefault();
      spaceDown = true;
    } else {
      const tool = ['select', 'text', ...openNotationTools()].find(kind => tools[kind].shortcut.toLowerCase() === key);
      if (tool) {
        event.preventDefault();
        if (!event.repeat) setTool(tool);
        canvas.focus({ preventScroll: true });
      }
    }
  }
});

document.addEventListener('keyup', event => { if (event.code === 'Space') spaceDown = false; });
window.addEventListener('blur', () => { spaceDown = false; });

new ResizeObserver(() => {
  if (followFit && state.items.length && surface.clientWidth && surface.clientHeight) fitDiagram();
  else setViewport();
}).observe(surface);

save();
paint();
