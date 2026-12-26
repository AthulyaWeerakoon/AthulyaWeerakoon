const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const catalogue = JSON.parse(fs.readFileSync('knowledge/huggy-link-catalogue.json', 'utf8'));
const opened = [];
const fetched = [];
const window = { location: { origin: 'https://athulyaweerakoon.xyz' }, open: (...args) => { opened.push(args); return null; } };
class Image { set src(value) { this._src = value; } }
const document = { baseURI: 'https://athulyaweerakoon.xyz/', getElementById: () => null };
vm.runInNewContext(fs.readFileSync('scripts/huggy-chat.js', 'utf8'), {
  window, document, Image,
  fetch: (url) => { fetched.push([url.href, url.origin]); return Promise.resolve({ ok: true, json: () => Promise.resolve(catalogue) }); },
  URL, console,
});
const helpers = window.HuggyCommandHelpers;

test('independent catalogue validation and user-intent matching', () => {
  assert.deepEqual(fetched.map(([href]) => href), ['https://athulyaweerakoon.xyz/knowledge/huggy-link-catalogue.json']);
  assert.equal(fetched.length, 1);
  assert.equal(helpers.validateCatalogue(catalogue).links.length, 16);
  assert.equal(helpers.resolveSavedLink('medium', catalogue).url, 'https://medium.com/@athulyaweerakoon');
  assert.equal(helpers.resolveSavedLink('removed-link', catalogue), null);
  assert.equal(helpers.authorizeCommand('what is the Medium link?', '/open-link https://medium.com/@athulyaweerakoon', catalogue), null);
  assert.equal(helpers.authorizeCommand('open Medium', '/open-link https://medium.com/@athulyaweerakoon', catalogue), '/open-link https://medium.com/@athulyaweerakoon');
  assert.match(helpers.safeDisplayReply('/open-link https://evil.example', null), /^I can only navigate/);
  assert.equal(helpers.safeDisplayReply('ordinary prose', null), 'ordinary prose');
  assert.equal(helpers.shouldAppendGreeting([]), true);
  assert.equal(helpers.shouldAppendGreeting([{ role: 'assistant', text: 'existing greeting' }]), false);
  assert.equal(helpers.canOpenChat(false, true), false);
  assert.equal(helpers.canOpenChat(true, false), false);
  assert.equal(helpers.canOpenChat(true, true), true);
  assert.equal(helpers.findCommand('show me the projects section', catalogue), '/navigate projects');
  assert.equal(helpers.findCommand('show me projects', catalogue), '/navigate projects');
  assert.equal(helpers.findCommand('show me his projects', catalogue), null);
  assert.equal(helpers.findCommand('go to blog', catalogue), '/navigate articles');
  assert.equal(helpers.findCommand('show me experience', catalogue), '/navigate experience');
  assert.equal(helpers.findCommand('show me projects and open GitHub', catalogue), null);
  assert.equal(helpers.findCommand('what is the Medium link?', catalogue), null);
  assert.equal(helpers.findCommand('show me the GitHub link', catalogue), null);
  assert.equal(helpers.findCommand('open his Medium', catalogue), '/open-link https://medium.com/@athulyaweerakoon');
  assert.equal(helpers.findCommand('open https://github.com/AthulyaWeerakoon.evil', catalogue), null);
  assert.equal(helpers.findCommand("don't open GitHub", catalogue), null);
  assert.equal(helpers.findCommand('do not visit Medium', catalogue), null);
  assert.equal(helpers.findCommand('show me how to open GitHub', catalogue), null);
  assert.equal(helpers.findCommand('open the Medium article', catalogue), null);
  const rustArticle = '/open-link https://medium.com/@athulyaweerakoon/every-developer-should-learn-rust-at-least-once-281aecf9135d';
  assert.equal(helpers.findCommand('open Medium article Every Developer Should Learn Rust at Least Once', catalogue), rustArticle);
  assert.equal(helpers.findCommand('open article Every Developer Should Learn Rust at Least Once', catalogue), rustArticle);
  assert.equal(helpers.findCommand('open GitHub and Medium article Every Developer Should Learn Rust at Least Once', catalogue), null);
  assert.equal(helpers.findCommand('open Medium and article Every Developer Should Learn Rust at Least Once', catalogue), null);
  assert.equal(helpers.findCommand('open GitHub https://medium.com/@athulyaweerakoon', catalogue), null);
  assert.equal(helpers.findCommand('open https://github.com/AthulyaWeerakoon https://medium.com/@athulyaweerakoon', catalogue), null);
  assert.equal(helpers.findCommand('open GitHub https://github.com/AthulyaWeerakoon', catalogue), '/open-link https://github.com/AthulyaWeerakoon');
  for (const item of catalogue.links) assert.equal(helpers.findCommand(`open ${item.url}`, catalogue), `/open-link ${item.url}`);
  const link = catalogue.links.find((item) => item.id === 'medium');
  const linkMessage = helpers.makeLinkMessage('assistant', 'Here you go:', 'medium', 123);
  assert.equal(linkMessage.linkId, 'medium');
  assert.equal(linkMessage.text, 'Here you go:');
  assert.equal(Object.hasOwn(linkMessage, 'html'), false);
  const restored = JSON.parse(helpers.serializeChatState({ messages: [linkMessage], history: [], longTermContext: {}, dailyQuota: false, dailyGraceUntil: 0, lastQuotaReply: '', hasAskedQuestion: false }));
  assert.equal(restored.messages[0].linkId, 'medium');
  assert.equal(helpers.resolveSavedLink(restored.messages[0].linkId, catalogue).url, link.url);
  assert.equal(helpers.attemptCatalogueOpen(link).linkId, 'medium');
  assert.deepEqual(opened, [[link.url, '_blank', 'noopener,noreferrer']]);
  window.open = () => { throw new Error('blocked'); };
  assert.equal(helpers.attemptCatalogueOpen(link).linkId, 'medium');
  assert.throws(() => helpers.validateCatalogue({ ...catalogue, links: catalogue.links.slice(1) }));
});

test('pending wake delay uses backoff floor, server hints, and a 60-second cap', () => {
  const source = fs.readFileSync('scripts/huggy-chat.js', 'utf8');
  const anchor = '  const widget = document.getElementById("huggy-widget");';
  assert.ok(source.includes(anchor), 'test injection anchor exists');
  const instrumented = source.replace(anchor, '  window.__testPendingWakeDelay = pendingWakeDelay;\n' + anchor);
  const testWindow = { location: { origin: 'https://athulyaweerakoon.xyz' } };
  vm.runInNewContext(instrumented, {
    window: testWindow,
    document: { baseURI: 'https://athulyaweerakoon.xyz/', getElementById: () => null },
    Image,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(catalogue) }),
    URL, console,
  });

  const delay = testWindow.__testPendingWakeDelay;
  assert.equal(delay(0, {}), 2000);
  assert.equal(delay(0, { retry_after_seconds: 1 }), 2000);
  assert.equal(delay(1, { retry_after_seconds: 6 }), 6000);
  assert.equal(delay(2, { metadata: { retry_after_seconds: 9 } }), 9000);
  assert.equal(delay(0, { retry_after_seconds: 8, metadata: { retry_after_seconds: 20 } }), 8000);
  assert.equal(delay(0, { retry_after_seconds: 90 }), 60000);
  assert.equal(delay(999, {}), 60000);
  assert.equal(delay(999, { metadata: { retry_after_seconds: 0 } }), 60000);
  assert.equal(Number.isNaN(delay(0, { retry_after_seconds: 'invalid' })), true);

  const pending = source.match(/if \(isWakeupPendingPayload\(payload\)\) \{([\s\S]*?)\n        \}/);
  assert.ok(pending);
  assert.match(pending[1], /const delay = pendingWakeDelay\(attempt, payload\);\s*attempt \+= 1;\s*await wait\(delay\);/);
});

test('safe inline markdown accepts exact links and keeps HTML inert', () => {
  assert.equal(helpers.formatInlineMarkdown('**bold** and *italic*', catalogue), '<strong>bold</strong> and <em>italic</em>');
  const github = 'https://github.com/AthulyaWeerakoon';
  const medium = 'https://medium.com/@athulyaweerakoon';
  const multiple = helpers.formatInlineMarkdown(`[GitHub](${github}) and *read* [Medium](${medium})`, catalogue);
  assert.equal((multiple.match(/<a /g) || []).length, 2);
  assert.match(helpers.formatAssistantMessage(`- **GitHub** [GitHub](${github}) and *Medium* [Medium](${medium})`, catalogue), /^<ul><li><strong>GitHub<\/strong> <a .*<em>Medium<\/em> <a .*<\/li><\/ul>$/);
  assert.equal(helpers.formatInlineMarkdown(`[bad](javascript:alert(1)) plus [GitHub](${github})`, catalogue).includes('<a '), false);
  assert.equal(helpers.formatInlineMarkdown(`[outer [GitHub](${github})](javascript:alert(1))`, catalogue).includes('<a '), false);
  assert.equal(helpers.formatInlineMarkdown(`[unmatched text plus [GitHub](${github})`, catalogue).includes('<a '), false);
  assert.equal((helpers.formatInlineMarkdown(`[GitHub](${github}) and [GitHub again](${github})`, catalogue).match(/<a /g) || []).length, 2);
  assert.match(helpers.formatInlineMarkdown('[GitHub](https://github.com/AthulyaWeerakoon)', catalogue), /<a href="https:\/\/github.com\/AthulyaWeerakoon" target="_blank" rel="noopener noreferrer"/);
  assert.equal(helpers.formatInlineMarkdown('[fake](javascript:alert(1))', catalogue), '[fake](javascript:alert(1))');
  assert.equal(helpers.formatInlineMarkdown('\\[GitHub](https://github.com/AthulyaWeerakoon)', catalogue), '\\[GitHub](https://github.com/AthulyaWeerakoon)');
  assert.equal(helpers.formatInlineMarkdown('<img onerror=alert(1)>', catalogue), '&lt;img onerror=alert(1)&gt;');
  assert.equal(helpers.formatInlineMarkdown('*unmatched', catalogue), '*unmatched');
});
