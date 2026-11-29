import { t } from './i18n';
/** `text` is the inscribed label area in the shape's 0–100 box: [left, top, width, height]. */
type Shape = { name: string; width: number; height: number; outline: string; detail?: string; text?: readonly [number, number, number, number] };

export const graphShapes = {
  process: { get name() { return t('graph.rectangle'); }, width: 146, height: 54, outline: 'M 4 0 H 96 Q 100 0 100 8 V 92 Q 100 100 96 100 H 4 Q 0 100 0 92 V 8 Q 0 0 4 0 Z' },
  rounded: { get name() { return t('graph.roundedRectangle'); }, width: 144, height: 70, outline: 'M 14 0 H 86 Q 100 0 100 29 V 71 Q 100 100 86 100 H 14 Q 0 100 0 71 V 29 Q 0 0 14 0 Z' },
  circle: { get name() { return t('graph.circle'); }, width: 92, height: 92, outline: 'M 0 50 A 50 50 0 1 1 100 50 A 50 50 0 1 1 0 50 Z', text: [15, 15, 70, 70] },
  oval: { get name() { return t('graph.ellipse'); }, width: 144, height: 80, outline: 'M 0 50 A 50 50 0 1 1 100 50 A 50 50 0 1 1 0 50 Z', text: [12, 15, 76, 70] },
  triangle: { get name() { return t('graph.triangle'); }, width: 110, height: 96, outline: 'M 50 0 L 100 100 H 0 Z', text: [24, 46, 52, 50] },
  decision: { get name() { return t('graph.diamond'); }, width: 146, height: 54, outline: 'M 50 0 L 100 50 L 50 100 L 0 50 Z', text: [21, 22, 58, 56] },
  pentagon: { get name() { return t('graph.pentagon'); }, width: 104, height: 96, outline: 'M 50 0 L 100 38 L 81 100 H 19 L 0 38 Z', text: [13, 30, 74, 62] },
  hexagon: { get name() { return t('graph.hexagon'); }, width: 122, height: 90, outline: 'M 25 0 H 75 L 100 50 L 75 100 H 25 L 0 50 Z', text: [17, 6, 66, 88] },
  star: { get name() { return t('graph.star'); }, width: 105, height: 100, outline: 'M 50 0 L 65 34 L 100 38 L 74 63 L 81 100 L 50 82 L 19 100 L 26 63 L 0 38 L 35 34 Z', text: [28, 36, 44, 40] },
  cross: { get name() { return t('graph.cross'); }, width: 96, height: 96, outline: 'M 35 0 H 65 V 35 H 100 V 65 H 65 V 100 H 35 V 65 H 0 V 35 H 35 Z', text: [8, 35, 84, 30] },
  callout: { get name() { return t('graph.speechBubble'); }, width: 138, height: 88, outline: 'M 10 0 H 90 Q 100 0 100 16 V 65 Q 100 82 90 82 H 38 L 20 100 V 82 H 10 Q 0 82 0 65 V 16 Q 0 0 10 0 Z', text: [3, 3, 94, 76] },
  cloud: { get name() { return t('graph.cloud'); }, width: 144, height: 93, outline: 'M 20 94 C 0 96 -7 64 9 49 C 4 25 20 11 34 19 C 37 -5 62 -6 71 15 C 88 11 98 26 94 46 C 109 66 96 96 78 92 C 62 103 42 102 29 94 Z', text: [14, 20, 72, 64] },
  arrowLeft: { get name() { return t('graph.leftArrow'); }, width: 130, height: 72, outline: 'M 0 50 L 39 0 V 27 H 100 V 73 H 39 V 100 Z', text: [30, 27, 67, 46] },
  arrowRight: { get name() { return t('graph.rightArrow'); }, width: 130, height: 72, outline: 'M 100 50 L 61 0 V 27 H 0 V 73 H 61 V 100 Z', text: [3, 27, 67, 46] },
  arrowBoth: { get name() { return t('graph.twoWayArrow'); }, width: 146, height: 72, outline: 'M 0 50 L 28 0 V 27 H 72 V 0 L 100 50 L 72 100 V 73 H 28 V 100 Z', text: [20, 27, 60, 46] },
  terminal: { get name() { return t('graph.startOrEnd'); }, width: 146, height: 54, outline: 'M 18.5 0 H 81.5 A 18.5 50 0 0 1 81.5 100 H 18.5 A 18.5 50 0 0 1 18.5 0 Z', text: [11, 0, 78, 100] },
  inputOutput: { get name() { return t('graph.inputOrOutput'); }, width: 146, height: 66, outline: 'M 17 0 H 100 L 83 100 H 0 Z', text: [13, 0, 74, 100] },
  document: { get name() { return t('graph.document'); }, width: 144, height: 88, outline: 'M 0 0 H 100 V 85 C 65 123 37 62 0 100 Z', text: [0, 0, 100, 82] },
  database: { get name() { return t('graph.database'); }, width: 102, height: 100,
    outline: 'M 0 18 A 50 18 0 0 1 100 18 V 82 A 50 18 0 0 1 0 82 Z', detail: 'M 0 18 A 50 18 0 0 0 100 18', text: [0, 30, 100, 56] },
  subprocess: { get name() { return t('graph.subprocess'); }, width: 146, height: 68,
    outline: 'M 0 0 H 100 V 100 H 0 Z', detail: 'M 14 0 V 100 M 86 0 V 100', text: [14, 0, 72, 100] },
  manualInput: { get name() { return t('graph.manualInput'); }, width: 144, height: 76, outline: 'M 0 24 L 100 0 V 100 H 0 Z', text: [0, 24, 100, 76] },
  delay: { get name() { return t('graph.delay'); }, width: 126, height: 72, outline: 'M 0 0 H 60 A 40 50 0 0 1 60 100 H 0 Z', text: [0, 0, 82, 100] },
  connector: { get name() { return t('graph.connectorPoint'); }, width: 42, height: 42, outline: 'M 0 50 A 50 50 0 1 1 100 50 A 50 50 0 1 1 0 50 Z', text: [8, 8, 84, 84] },
} satisfies Record<string, Shape>;

export type GraphShape = keyof typeof graphShapes;

export function isGraphShape(value: string): value is GraphShape {
  return Object.hasOwn(graphShapes, value);
}

export function graphShape(shape: GraphShape): Shape {
  return graphShapes[shape];
}

export const shapeGroups = {
  '基础图形': [
    'process', 'rounded', 'circle', 'oval', 'triangle',
    'decision', 'pentagon', 'hexagon', 'star', 'cross',
    'callout', 'cloud', 'arrowLeft', 'arrowRight', 'arrowBoth',
  ],
  '流程图': [
    'terminal', 'process', 'decision', 'inputOutput', 'document',
    'database', 'subprocess', 'manualInput', 'delay', 'connector',
  ],
} as const satisfies Record<string, readonly GraphShape[]>;
