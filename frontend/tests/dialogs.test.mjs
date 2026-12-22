import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { keepFocus, returnFocus, topDialog } from '../src/utils/dialogs.ts';

/** Just enough of a page: the dialogs with their controls, and one control behind them. */
function page({ dialogs }) {
  const body = { name: 'body' };
  const control = (name, change = {}) => {
    const element = {
      name, tabIndex: 0, disabled: false, visible: true, ...change,
      matches: () => element.disabled,
      getClientRects: () => (element.visible ? [{}] : []),
      focus: () => { globalThis.document.activeElement = element; },
    };
    return element;
  };
  const behind = control('tab behind');
  const open = dialogs.map((controls) => {
    const inside = controls.map(([name, change]) => control(name, change));
    return {
      contains: (element) => inside.includes(element),
      querySelectorAll: () => inside,
    };
  });
  globalThis.document = { body, activeElement: body, querySelectorAll: () => open };
  return { behind, open };
}
const focused = () => globalThis.document.activeElement.name;
const press = (key, change = {}) => {
  const e = {
    key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, stopped: 0,
    preventDefault() { this.stopped += 1; }, stopPropagation() { this.stopped += 1; }, ...change,
  };
  keepFocus(e);
  return e.stopped === 2;
};
afterEach(() => { delete globalThis.document; });

const save = [['name'], ['off', { disabled: true }], ['close'], ['save']];
const back = { shiftKey: true };

test('Tab goes round inside the dialog on top', () => {
  const { open } = page({ dialogs: [save, [['cancel'], ['replace']]] });
  assert.equal(topDialog(), open[1]);
  const [cancel, replace] = open[1].querySelectorAll();
  replace.focus();
  assert.equal(press('Tab', { isComposing: true }), false, 'it goes through the candidates of the input method');
  assert.equal(press('Tab'), true);
  assert.equal(focused(), 'cancel');
  assert.equal(press('Tab', back), true);
  assert.equal(focused(), 'replace');
  // Between two controls the page itself moves the focus.
  assert.equal(press('Tab', back), false);
  cancel.focus();
  assert.equal(press('Tab'), false);
  assert.equal(press('Enter'), false);
  assert.equal(focused(), 'cancel');
});

test('controls that cannot take the focus are passed over', () => {
  const { open: [dialog] } = page({
    dialogs: [[['hidden', { visible: false }], ['skipped', { tabIndex: -1 }], ...save, ['off', { disabled: true }]]],
  });
  dialog.querySelectorAll().find(({ name }) => name === 'save').focus();
  press('Tab');
  assert.equal(focused(), 'name');
  press('Tab', back);
  assert.equal(focused(), 'save');
});

test('Enter on the button that opened the dialog goes into it instead of pressing again', () => {
  const { behind } = page({ dialogs: [save] });
  for (const key of ['Enter', 'Tab']) {
    behind.focus();
    assert.equal(press(key), true);
    assert.equal(focused(), 'name');
  }
  assert.equal(press('Enter'), false, 'now it is the dialog control that gets it');

  behind.focus();
  for (const [key, change] of [['Escape'], ['q', { metaKey: true }], ['Tab', { ctrlKey: true }]]) {
    assert.equal(press(key, change), false, key);
  }
  assert.equal(focused(), 'tab behind');
  returnFocus({ target: behind });
  assert.equal(focused(), 'name', 'however it got there');

  globalThis.document.activeElement = globalThis.document.body;
  assert.equal(press(' '), false, 'with no control focused, Space scrolls the dialog');
});

test('without a dialog nothing is touched', () => {
  const { behind } = page({ dialogs: [] });
  behind.focus();
  returnFocus({ target: behind });
  assert.equal(press('Enter'), false);
  assert.equal(press('Tab'), false);
  assert.equal(focused(), 'tab behind');
});
