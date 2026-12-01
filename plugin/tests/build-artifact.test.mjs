import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const artifact = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8');

test('产物沿用 ModuleLoader 注册格式', () => {
  assert.ok(artifact.includes('window.__ModuleLoader__.load('));
  assert.ok(artifact.includes("id: 'dsh-plugin-yearning'"));
});

test('产物带 esbuild CJS 包装标记', () => {
  assert.ok(artifact.includes('var module = { exports: {} }'));
});

test('React 仍由宿主 require 提供', () => {
  assert.ok(artifact.includes('require("react")') || artifact.includes("require('react')"));
});

test('CodeMirror 已内联，没有运行时 require', () => {
  assert.ok(!artifact.includes('require("@codemirror/'));
  assert.ok(!artifact.includes("require('@codemirror/"));
});

test('产物体积超过 100KB（CM6 内联的证据）', () => {
  assert.ok(Buffer.byteLength(artifact) > 100 * 1024);
});
