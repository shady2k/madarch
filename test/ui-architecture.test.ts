import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareUiDebt, DRAWING_ELEMENTS, DRAWING_PRIMITIVES, isUiSource, KIT_DRAWING_MODULES, RAW_UI_ELEMENTS, readUiBaseline, renderUiBaseline, scanUi, uiViolations, UI_NO_BASELINE_RULES,
} from '../scripts/check/architecture/ui.js';
const file = 'wiki/app/src/knowledge/fixture.tsx';
const rules = (source: string) => uiViolations(file, source).map(entry => entry.rule);
const rulesIn = (path: string, source: string) => uiViolations(path, source).map(entry => entry.rule);
const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('UI kit architecture', () => {
  test('whole-dialog scrolling is refused with its source line, including kit surfaces', () => {
    for (const name of ['DialogContent', 'DialogPreview', 'SheetContent', 'DialogPrimitive.Content']) {
      for (const file of ['wiki/app/src/knowledge/fixture.tsx', 'wiki/app/src/components/ui/dialog.tsx']) {
        const found = uiViolations(file, `const view = (
<${name} className="flex overflow-y-auto" />);`);
        expect(found).toContainEqual(expect.objectContaining({ rule: 'dialog-whole-scroll', file, line: 2 }));
      }
    }
    expect(rules('import * as Modal from "@/components/ui/dialog.js"; const view = <Modal.DialogContent className="overflow-auto" />')).toContain('dialog-whole-scroll');
    expect(rules('import { DialogContent as Modal } from "@/components/ui/dialog.js"; const view = <Modal className={`overflow-y-auto ${extra}`} />')).toContain('dialog-whole-scroll');
    expect(rules('const surface = "overflow-y-auto"; const view = <DialogContent className={cn(surface)} />')).toContain('dialog-whole-scroll');
    expect(rules('<DialogContent><DialogHeader /><DialogBody className="overflow-y-auto" /><DialogFooter /></DialogContent>')).toEqual([]);
  });
  test('sidebar icons reject empty AST literals independent of whitespace', () => {
    for (const value of [' null ', ' undefined ', ' false ', ' true ']) {
      expect(rules(`<NavigationLink icon={${value}} />`)).toContain('sidebar-missing-icon');
    }
  });
  test('every sidebar entry requires its kit-owned icon', () => {
    for (const name of ['NavigationLink', 'NavigationGroupTrigger', 'NavigationSubheading']) {
      expect(rules(`<${name}>Label</${name}>`)).toContain('sidebar-missing-icon');
      expect(rules(`import * as Nav from "@/components/ui/navigation.js"; const view = <Nav.${name} />`)).toContain('sidebar-missing-icon');
      expect(rules(`<${name} icon={ null }>Label</${name}>`)).toContain('sidebar-missing-icon');
      expect(rules(`<${name} icon={null}>Label</${name}>`)).toContain('sidebar-missing-icon');
      expect(rules(`<${name} icon={HomeIcon}>Label</${name}>`)).toEqual([]);
    }
  });
  test('every centralized native UI tag is refused', () => {
    for (const tag of RAW_UI_ELEMENTS) expect(rules(`const node = <${tag} />`)).toContain('raw-ui-element');
  });
  test('inline style on intrinsic and kit JSX is refused', () => {
    for (const tag of ['div', 'Panel']) expect(rules(`const node = <${tag} style={{ color: 'red' }} />`)).toContain('inline-style');
  });
  test('styled-components import is refused', () => {
    expect(rules(`import styled from 'styled-components';`)).toContain('styled-components');
    expect(rules(`import { css } from 'styled-components/macro';`)).toContain('styled-components');
  });
  test('arbitrary Tailwind values in JSX strings and expressions are refused', () => {
    for (const value of ['"max-w-[70ch]"', '"max-w-prose"', '"md:max-w-lg"', '"w-[23px]"', `{active ? 'hover:bg-[#fff]' : 'p-2'}`, '{`w-[${width}px]`}', `{cn('grid-cols-[1fr_2fr]', extra)}`]) {
      expect(rules(`const node = <Panel className=${value} />`)).toContain('arbitrary-tailwind');
    }
  });
  test('local JSX function components with intrinsic className are refused', () => {
    for (const source of [
      'function Tile() { return <div className="p-2" />; }',
      'const Tile = () => <section><span className="text-sm" /></section>;',
      'const Tile = function() { return <div className="p-2" />; };',
      'const Tile = memo(forwardRef(() => <div className="p-2" />));',
      'function Tile() { return items.map(item => <div className="p-2" />); }',
    ]) expect(rules(source)).toContain('local-styled-component');
  });
  test('kit-only composition, ordinary strings, and unstyled content pass', () => {
    expect(rules(`import { Panel, Button, Stack } from '../components/ui';
      export function Page() { return <Stack><Panel><h1>Title</h1><Button>Save</Button></Panel></Stack>; }
      const example = '<button style={} className="w-[4px]" />';
      // <button style={{}} />
    `)).toEqual([]);
    expect(rules('function Tile() { const unrelated = () => <div className="p-2" />; return <Panel />; }')).toEqual([]);
  });
  test('only non-test application TSX outside the kit is checked', () => {
    for (const excluded of ['wiki/app/src/components/ui/panel.tsx', 'wiki/app/src/page.test.tsx', 'wiki/app/src/page.spec.tsx', 'wiki/app/src/__tests__/page.tsx', 'src/page.tsx']) {
      expect(isUiSource(excluded)).toBe(false);
      expect(uiViolations(excluded, '<button />')).toEqual([]);
    }
    expect(isUiSource(file)).toBe(true);
  });
  test('baseline refuses new, stale and duplicate debt and round-trips deterministically', () => {
    const found = uiViolations(file, 'const view = <button />');
    expect(compareUiDebt(found, []).added).toEqual(found);
    expect(compareUiDebt([], found).stale).toEqual(found);
    expect(compareUiDebt(found, [...found, ...found]).duplicated).toEqual(found);
    const baseline = readUiBaseline(renderUiBaseline(found));
    expect(compareUiDebt(found, baseline)).toEqual({ added: [], stale: [], duplicated: [] });
    expect(() => readUiBaseline('[{"rule":"unknown"}]')).toThrow();
  });
  test('line shifts preserve identity but additional identical violations are new', () => {
    const before = uiViolations(file, 'const view = <button />');
    expect(compareUiDebt(uiViolations(file, '\n\nconst view = <button />'), before).added).toEqual([]);
    expect(compareUiDebt(uiViolations(file, 'const view = <><button /><button /></>'), before).added).toHaveLength(1);
  });
});

describe('the app draws no picture of its own', () => {
  test('every drawing element is refused, one finding for one picture', () => {
    for (const tag of DRAWING_ELEMENTS) expect(rules(`const view = <${tag} />;`)).toContain('drawing-element');
    // The marks inside a surface are the same picture: the surface is the one finding.
    const picture = uiViolations(file, 'const view = <svg viewBox="0 0 10 10"><defs><marker /></defs><g><path d="M0,0" /><rect /></g></svg>;');
    expect(picture).toHaveLength(1);
    expect(picture[0]).toMatchObject({ rule: 'drawing-element', file });
    // An ordinary element and the kit's own names are no drawing.
    expect(rules('const view = <div><span>text</span></div>;')).toEqual([]);
  });

  test('a production TypeScript module is read as well as TSX, and a test is not', () => {
    expect(isUiSource('wiki/app/src/components/drawing-helper.ts')).toBe(true);
    expect(rulesIn('wiki/app/src/components/drawing-helper.ts', 'const view = document.createElementNS("http://www.w3.org/2000/svg", "svg");')).toContain('drawing-factory');
    expect(uiViolations('wiki/app/src/components/drawing-helper.test.ts', 'const view = document.createElementNS("http://www.w3.org/2000/svg", "svg");')).toEqual([]);
  });

  test('the factories that make a picture are refused, and the app\'s own DOM work is not', () => {
    for (const source of [
      'const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");',
      'const node = document.createElement("svg");',
      'const node = document.createElement("canvas");',
      'const node = document.createElement(tag);',
      'const pen = surface.getContext("2d");',
      'const offscreen = new OffscreenCanvas(640, 480);',
    ]) expect(rules(source)).toContain('drawing-factory');
    // The renderer panes mount their styles and the app mounts its own nodes, which draws nothing.
    for (const source of ['const style = document.createElement("style");', 'const node = document.createElement("div");']) {
      expect(rules(source)).toEqual([]);
    }
  });

  test('markup that is put into the DOM is refused, and a literal <svg> that is never inserted is no picture', () => {
    for (const source of [
      'const markup = "<svg width=\"10\" height=\"10\"></svg>"; node.innerHTML = markup;',
      'const markup = "<canvas></canvas>"; node.outerHTML = markup;',
      'const markup = `<svg>${rows}</svg>`; node.insertAdjacentHTML("beforeend", markup);',
      'const view = <div dangerouslySetInnerHTML={{ __html: "<svg><path /></svg>" }} />;',
      'document.write("<svg></svg>");',
    ]) expect(rules(source)).toContain('drawing-markup');
    // The help a page shows, a selector and the markup a sanitized value carries draw nothing by themselves.
    for (const source of [
      'const help = "Write <svg viewBox=\"0 0 1 1\"> for a picture";',
      'const element = frame.querySelector("svg"); const word = "svg";',
      'const view = <ReadingContent dangerouslySetInnerHTML={{ __html: html }} />;',
    ]) expect(rules(source)).toEqual([]);
  });

  test('the kit\'s drawing primitives are the kit\'s, not a page\'s', () => {
    expect(rules('import { DrawingPath, DrawingRect } from "./ui/drawing.js";')).toContain('drawing-primitive');
    expect(uiViolations('wiki/app/src/components/diagram-panes/erd-pane.tsx', 'import { DrawingGroup } from "../ui/drawing.js";').map(entry => entry.rule)).toContain('drawing-primitive');
    const found = uiViolations(file, `import { ${[...DRAWING_PRIMITIVES].join(', ')}, DrawingSurface } from './ui/drawing.js';`);
    expect(found).toHaveLength(1);
    expect(found[0]!.subject.split(',')).toContain('DrawingPath');
    // The surfaces, the code view and the zoom frame draw nothing: the renderer panes compose them.
    for (const source of [
      'import { DrawingSurface, EmbeddedFrame } from "../ui/drawing.js";',
      'import { DiagramScaled, DiagramZoomBar, DiagramZoomBox } from "../ui/drawing.js";',
      'import { FileSource } from "./ui/drawing.js";',
    ]) expect(rules(source)).toEqual([]);
  });

  test('the kit\'s drawing modules own the pictures, and any other kit module draws no more than a page (ALX-2806, finding 5)', () => {
    for (const module of Object.keys(KIT_DRAWING_MODULES)) {
      expect(rulesIn(module, 'export function Part() { return <svg><path d="M0,0" /></svg>; }')).toEqual([]);
    }
    // A new component under the kit that draws a picture is a private renderer there as much as in a page.
    for (const module of ['wiki/app/src/components/ui/carousel.tsx', 'wiki/app/src/components/ui/panel.tsx']) {
      expect(rulesIn(module, 'export function Slide() { return <svg viewBox="0 0 10 10"><path d="M0,0" /></svg>; }')).toContain('drawing-element');
      expect(rulesIn(module, 'const mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");')).toContain('drawing-factory');
    }
    // A TypeScript module of the kit is read the same way: a canvas made there is a picture, and the app's own DOM work is not.
    expect(rulesIn('wiki/app/src/components/ui/new-canvas.ts', 'export function mount() { return document.createElement("canvas"); }')).toContain('drawing-factory');
    expect(rulesIn('wiki/app/src/components/ui/new-canvas.ts', 'export function mount() { return document.createElement("style"); }')).toEqual([]);
  });

  test('the gate\'s walk reads a kit module in TypeScript as well as TSX (ALX-2806, finding 5)', () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-ui-scan-'));
    roots.push(root);
    mkdirSync(join(root, 'wiki/app/src/components/ui'), { recursive: true });
    writeFileSync(join(root, 'wiki/app/src/components/ui/new-canvas.ts'), 'export function mount() { return document.createElement("canvas"); }\n');
    writeFileSync(join(root, 'wiki/app/src/components/ui/notes.ts'), 'export function note() { return document.createElement("div"); }\n');
    expect(scanUi(root).map(entry => `${entry.rule}:${entry.file}`)).toEqual(['drawing-factory:wiki/app/src/components/ui/new-canvas.ts']);
  });

  test('a namespace import of the kit\'s drawing parts draws exactly what the named import draws', () => {
    expect(rules('import * as Kit from "./ui/drawing.js"; const view = <Kit.DrawingPath d="M0,0" />;')).toContain('drawing-primitive');
    expect(rules('import * as Kit from "./ui/drawing.js"; const view = <Kit.Drawing><Kit.DrawingRect /></Kit.Drawing>;')).toContain('drawing-primitive');
    // A namespace that takes the surfaces and the zoom frame only draws nothing.
    expect(rules('import * as Kit from "./ui/drawing.js"; const view = <Kit.DrawingSurface><Kit.DiagramScaled /></Kit.DrawingSurface>;')).toEqual([]);
  });

  test('React\'s own element factory makes the same picture as a JSX mark', () => {
    for (const source of [
      'import * as React from "react"; const node = React.createElement("svg");',
      'import { createElement } from "react"; const node = createElement("canvas");',
      'import { jsx as element } from "react/jsx-runtime"; const node = element("svg", {});',
      'import * as React from "react"; const node = React.createElement(tag);',
    ]) expect(rules(source)).toContain('drawing-factory');
    // A component of the app's own, an ordinary tag and a word are no picture.
    for (const source of [
      'import * as React from "react"; const node = React.createElement(Panel);',
      'import * as React from "react"; const node = React.createElement("div");',
      'import { useState } from "react"; const [tag] = useState("svg");',
    ]) expect(rules(source)).toEqual([]);
  });

  test('an element\'s own getContext and an XHTML element are no drawing', () => {
    expect(rules('const context = store.getContext(); const held = registry.getContext("scope");')).toEqual([]);
    expect(rules('const pen = surface.getContext("2d");')).toContain('drawing-factory');
    expect(rules('const node = document.createElementNS("http://www.w3.org/1999/xhtml", "div");')).toEqual([]);
    expect(rules('const node = document.createElementNS("http://www.w3.org/2000/svg", "g");')).toContain('drawing-factory');
    expect(rules('const node = document.createElementNS("http://www.w3.org/2000/svg", "div");')).toContain('drawing-factory');
    expect(rules('const node = document.createElementNS(namespace, "div");')).toEqual([]);
    expect(rules('const node = document.createElementNS("http://www.w3.org/1999/xhtml", name);')).toContain('drawing-factory');
  });

  test('the kit and its own review surface show the pictures, and a page does not', () => {
    // The kit owns the surfaces (icons, the shell's mark, the drawing parts) and the review page shows every part.
    expect(rulesIn('wiki/app/src/components/ui/shell.tsx', 'export function Mark() { return <svg><text>m</text></svg>; }')).toEqual([]);
    expect(rulesIn('wiki/app/src/components/ui/drawing.tsx', 'export function Drawing(props) { return <svg {...props} />; }')).toEqual([]);
    expect(rulesIn('wiki/app/src/kit-page.tsx', 'import { Drawing, DrawingRect } from "./components/ui/drawing.js"; const view = <Drawing><DrawingRect /></Drawing>;')).toEqual([]);
    // Every other module of the app draws through its diagram section's renderer.
    expect(rulesIn('wiki/app/src/components/some-page.tsx', 'import { DrawingRect } from "./ui/drawing.js";')).toContain('drawing-primitive');
  });

  test('the drawing rules take no baseline, so no list can waive one', () => {
    expect(UI_NO_BASELINE_RULES).toEqual(['drawing-element', 'drawing-factory', 'drawing-markup', 'drawing-primitive']);
    const listed = uiViolations(file, 'const view = <svg />;');
    expect(listed.map(entry => entry.rule)).toEqual(['drawing-element']);
    expect(() => readUiBaseline(renderUiBaseline(listed))).not.toThrow();
    // Written by hand, the entry is refused rather than accepted.
    expect(() => readUiBaseline(JSON.stringify(listed.map(({ rule, file, subject }) => ({ rule, file, subject }))))).toThrow(/takes no baseline/);
    // And the renderer never writes one, even where a caller asks for the whole list.
    expect(renderUiBaseline(listed)).toBe('[]\n');
    expect(renderUiBaseline([...listed, ...uiViolations(file, 'const view = <button />;')])).not.toContain('drawing-element');
  });
});
