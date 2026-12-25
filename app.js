// Bill Split UI. Uses the pure functions from logic.js.
(function () {
  'use strict';

  var STORAGE_KEY = 'billsplit-v1';
  var state = { people: [], expenses: [], nextId: 1 };
  var picked = new Set();
  var toastTimer = null;

  function $(id) { return document.getElementById(id); }
  var els = {
    personForm: $('person-form'),
    personName: $('person-name'),
    peopleHint: $('people-hint'),
    peopleList: $('people-list'),
    expenseForm: $('expense-form'),
    payer: $('payer'),
    amount: $('amount'),
    sharePicker: $('share-picker'),
    modeInputs: document.querySelectorAll('input[name="split-mode"]'),
    expenseError: $('expense-error'),
    expenseTotal: $('expense-total'),
    expenseList: $('expense-list'),
    addExpenseBtn: document.querySelector('.add-expense'),
    resultsBody: $('results-body'),
    shareBtn: $('share-btn'),
    resetBtn: $('reset-btn'),
    toast: $('toast')
  };

  function newId() { return 'p' + state.nextId++; }
  function findPerson(id) {
    for (var i = 0; i < state.people.length; i++) if (state.people[i].id === id) return state.people[i];
    return null;
  }
  function currentMode() {
    return els.expenseForm.querySelector('input[name="split-mode"]:checked').value;
  }
  function resetPicked() {
    picked.clear();
    state.people.forEach(function (p) { picked.add(p.id); });
  }

  function showToast(msg, ms) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, ms || 2600);
  }
  function showError(msg) {
    els.expenseError.textContent = msg;
    els.expenseError.hidden = false;
    els.amount.setAttribute('aria-invalid', 'true');
  }
  function hideError() {
    els.expenseError.hidden = true;
    els.expenseError.textContent = '';
    els.amount.removeAttribute('aria-invalid');
  }

  function save() {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(toBill(state.people, state.expenses))); } catch (err) { /* storage can be blocked */ }
  }

  function setBill(bill) {
    var parsed = fromBill(bill, newId);
    state.people = parsed.people;
    state.expenses = parsed.expenses;
    resetPicked();
  }

  function renderPeople() {
    els.peopleList.textContent = '';
    state.people.forEach(function (p) {
      var li = document.createElement('li');
      li.className = 'chip';
      var name = document.createElement('span');
      name.textContent = p.name;
      var x = document.createElement('button');
      x.type = 'button';
      x.className = 'chip-x';
      x.setAttribute('aria-label', 'Remove ' + p.name);
      x.textContent = '\u00d7';
      x.addEventListener('click', function () { removePerson(p.id); });
      li.append(name, x);
      els.peopleList.append(li);
    });
    els.peopleHint.hidden = state.people.length > 0;
    els.addExpenseBtn.disabled = state.people.length === 0;
  }

  function syncPayer() {
    var prev = els.payer.value;
    els.payer.textContent = '';
    state.people.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      els.payer.append(o);
    });
    if (state.people.some(function (p) { return p.id === prev; })) els.payer.value = prev;
  }

  function rebuildPicker() {
    els.sharePicker.textContent = '';
    if (state.people.length === 0) {
      var none = document.createElement('p');
      none.className = 'hint';
      none.textContent = 'Add people first.';
      els.sharePicker.append(none);
      return;
    }
    state.people.forEach(function (p) {
      var label = document.createElement('label');
      label.className = 'share-opt';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = p.id;
      cb.checked = picked.has(p.id);
      cb.addEventListener('change', function () {
        if (cb.checked) picked.add(p.id); else picked.delete(p.id);
        hideError();
      });
      var span = document.createElement('span');
      span.textContent = p.name;
      label.append(cb, span);
      els.sharePicker.append(label);
    });
  }

  function renderExpenses() {
    els.expenseList.textContent = '';
    var total = 0;
    state.expenses.forEach(function (e) {
      total += e.cents;
      var payer = findPerson(e.payer);
      var li = document.createElement('li');
      li.className = 'exp';
      var text = document.createElement('div');
      text.className = 'exp-text';
      var main = document.createElement('span');
      main.textContent = (payer ? payer.name : '?') + ' paid ' + formatCents(e.cents);
      var sub = document.createElement('span');
      sub.className = 'exp-sub';
      sub.textContent = e.shares == null
        ? 'Shared by everyone'
        : 'Shared by ' + e.shares.map(function (id) { var p = findPerson(id); return p ? p.name : '?'; }).join(', ');
      text.append(main, sub);
      var x = document.createElement('button');
      x.type = 'button';
      x.className = 'remove';
      x.setAttribute('aria-label', 'Remove expense: ' + main.textContent);
      x.textContent = '\u00d7';
      x.addEventListener('click', function () { removeExpense(e.id); });
      li.append(text, x);
      els.expenseList.append(li);
    });
    els.expenseTotal.textContent = state.expenses.length ? 'Total ' + formatCents(total) : '';
  }

  function renderResults() {
    els.resultsBody.textContent = '';
    els.shareBtn.disabled = state.expenses.length === 0;
    els.resetBtn.disabled = state.people.length === 0 && state.expenses.length === 0;
    if (state.expenses.length === 0) {
      var hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'Add expenses to see who pays whom.';
      els.resultsBody.append(hint);
      return;
    }
    var result = settleUp(state.people, state.expenses);
    if (result.payments.length === 0) {
      var done = document.createElement('p');
      done.className = 'hint';
      done.textContent = 'All settled up. No payments needed.';
      els.resultsBody.append(done);
      return;
    }
    var list = document.createElement('ul');
    list.className = 'payments';
    result.payments.forEach(function (pay) {
      var li = document.createElement('li');
      li.className = 'pay';
      var from = document.createElement('strong');
      from.textContent = pay.from;
      var to = document.createElement('strong');
      to.textContent = pay.to;
      var amt = document.createElement('span');
      amt.className = 'amt';
      amt.textContent = formatCents(pay.cents);
      li.append(from, ' pays ', to, ' ', amt);
      list.append(li);
    });
    els.resultsBody.append(list);
  }

  function renderAll() {
    renderPeople();
    syncPayer();
    rebuildPicker();
    renderExpenses();
    renderResults();
    save();
  }

  function removePerson(id) {
    var person = findPerson(id);
    if (!person) return;
    var used = state.expenses.some(function (e) { return e.payer === id || (e.shares && e.shares.indexOf(id) !== -1); });
    if (used && !confirm('Remove ' + person.name + '? Expenses for ' + person.name + ' will also be removed.')) return;
    state.people = state.people.filter(function (p) { return p.id !== id; });
    state.expenses = state.expenses.filter(function (e) {
      if (e.payer === id) return false;
      if (e.shares) {
        e.shares = e.shares.filter(function (s) { return s !== id; });
        if (e.shares.length === 0) return false;
      }
      return true;
    });
    picked.delete(id);
    renderPeople();
    syncPayer();
    rebuildPicker();
    renderExpenses();
    renderResults();
    save();
  }

  function removeExpense(id) {
    state.expenses = state.expenses.filter(function (e) { return e.id !== id; });
    renderExpenses();
    renderResults();
    save();
  }

  els.personForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = els.personName.value.trim().replace(/\s+/g, ' ').slice(0, 24);
    if (!name) { els.personName.focus(); return; }
    var clash = state.people.some(function (p) { return p.name.toLowerCase() === name.toLowerCase(); });
    if (clash) { showToast(name + ' is already in the list.'); els.personName.select(); return; }
    var person = { id: newId(), name: name };
    state.people.push(person);
    picked.add(person.id);
    els.personName.value = '';
    renderPeople();
    syncPayer();
    rebuildPicker();
    renderResults();
    save();
    els.personName.focus();
  });

  els.modeInputs.forEach(function (input) {
    input.addEventListener('change', function () {
      var some = currentMode() === 'some';
      if (some && picked.size === 0) resetPicked();
      els.sharePicker.hidden = !some;
      if (some) rebuildPicker();
      hideError();
    });
  });

  els.amount.addEventListener('input', hideError);

  els.expenseForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    hideError();
    if (state.people.length === 0) { showError('Add a person first.'); return; }
    var cents = parseAmount(els.amount.value);
    if (cents === null) { showError('Enter an amount like 12.50.'); els.amount.focus(); return; }
    var payer = els.payer.value;
    if (!findPerson(payer)) { showError('Choose who paid.'); return; }
    var shares = null;
    if (currentMode() === 'some') {
      shares = state.people.filter(function (p) { return picked.has(p.id); }).map(function (p) { return p.id; });
      if (shares.length === 0) { showError('Choose at least one person to share with.'); return; }
    }
    state.expenses.push({ id: newId(), payer: payer, cents: cents, shares: shares });
    els.amount.value = '';
    els.expenseForm.querySelector('input[name="split-mode"][value="all"]').checked = true;
    els.sharePicker.hidden = true;
    resetPicked();
    renderExpenses();
    renderResults();
    save();
    els.amount.focus();
  });

  els.shareBtn.addEventListener('click', async function () {
    if (state.expenses.length === 0) { showToast('Add an expense first.'); return; }
    var url = location.href.split('#')[0] + '#b=' + await encodeBill(toBill(state.people, state.expenses));
    var copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch (err) { /* try the older copy method below */ }
    if (!copied) {
      var ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      try { copied = document.execCommand('copy'); } catch (err) {}
      ta.remove();
    }
    if (copied) showToast('Link copied. Send it to your group.');
    else prompt('Copy this link to share the bill:', url);
  });

  els.resetBtn.addEventListener('click', function () {
    if (state.people.length === 0 && state.expenses.length === 0) return;
    if (!confirm('Start over? This clears all people and expenses.')) return;
    state.people = [];
    state.expenses = [];
    state.nextId = 1;
    picked.clear();
    els.personName.value = '';
    els.amount.value = '';
    hideError();
    els.expenseForm.querySelector('input[name="split-mode"][value="all"]').checked = true;
    els.sharePicker.hidden = true;
    renderAll();
    showToast('Bill cleared.');
  });

  async function loadHash(hash) {
    var m = hash.match(/^#b=(.+)$/);
    if (!m) return;
    try {
      setBill(await decodeBill(m[1]));
      renderAll();
      showToast('Bill loaded from link.');
    } catch (err) {
      state.people = [];
      state.expenses = [];
      state.nextId = 1;
      picked.clear();
      renderAll();
      showToast('This link is not valid. Started with an empty bill.', 4200);
    }
  }

  async function init() {
    if (/^#b=/.test(location.hash)) {
      await loadHash(location.hash);
      return;
    }
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setBill(JSON.parse(raw));
    } catch (err) { /* ignore broken saved data */ }
    renderAll();
  }

  window.addEventListener('hashchange', function () {
    if (/^#b=/.test(location.hash)) loadHash(location.hash);
  });

  init();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* offline cache is optional */ });
    });
  }
})();
