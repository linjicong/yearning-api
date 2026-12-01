import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSqlContext, buildSqlCompletionItems } from '../src/sql-completion.js';

test('FROM 之后期望补全表', () => {
  assert.equal(analyzeSqlContext('SELECT * FROM ').expect, 'table');
});

test('别名加点号时期望补该表列并返回别名', () => {
  const r = analyzeSqlContext('SELECT * FROM users u WHERE u.');
  assert.equal(r.expect, 'column');
  assert.equal(r.alias, 'u');
});

test('普通输入词返回 mixed 与词干', () => {
  const r = analyzeSqlContext('SELECT na');
  assert.equal(r.expect, 'mixed');
  assert.equal(r.word, 'na');
});

test('空输入返回 mixed', () => {
  assert.equal(analyzeSqlContext('').expect, 'mixed');
});

test('表上下文加权表项高于关键字', () => {
  const items = buildSqlCompletionItems({
    before: 'SELECT * FROM ', schemas: ['db1'], tables: ['users', 'orders'],
    columns: { users: ['id', 'name'] }, keywords: ['SELECT'], functions: ['COUNT'],
  });
  const byLabel = Object.fromEntries(items.map((x) => [x.label, x]));
  assert.ok(byLabel.users && byLabel.orders);
  assert.equal(byLabel.users.type, 'table');
  assert.ok(byLabel.users.boost > byLabel.SELECT.boost);
  assert.ok(byLabel.orders.boost > byLabel.SELECT.boost);
});

test('无列数据时仍返回表与关键字且不抛异常', () => {
  const items = buildSqlCompletionItems({
    before: 'SELECT * FROM ', schemas: ['db1'], tables: ['users'],
    columns: {}, keywords: ['SELECT'], functions: ['COUNT'],
  });
  const labels = items.map((x) => x.label);
  assert.ok(labels.includes('users'));
  assert.ok(labels.includes('SELECT'));
});
