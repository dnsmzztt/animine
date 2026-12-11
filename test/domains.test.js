'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDomainRegistry, defaults } = require('../source-domains');

const catalog = { status: 200, text: JSON.stringify({ data: [{ id: 12, slug: 'one-piece', title: 'One Piece', variants: [] }] }) };

test('verifica la API sul dominio di destinazione e condivide il controllo simultaneo', async () => {
  const updated = 'https://animeunity.example';
  const visits = [];
  const saved = {};
  const registry = createDomainRegistry(async url => {
    visits.push(url);
    if (url === defaults.unity + '/api/top-anime') return { status: 404 };
    if (url === defaults.unity + '/') return { status: 301, headers: { location: updated } };
    if (url === updated + '/api/top-anime') return catalog;
    throw new Error('URL inatteso');
  }, saved, (key, value) => { saved[key] = value; });
  const [a, b] = await Promise.all([registry.check('unity'), registry.check('unity')]);
  assert.equal(a.origin, updated);
  assert.equal(b.ok, true);
  await registry.check('unity');
  assert.equal(visits.length, 3);
  assert.equal(createDomainRegistry(null, saved, null).state.unity.origin, updated);
});

test('consulta la lista Saturn dopo un guasto e ignora siti estranei e pagine prive di catalogo', async () => {
  const updated = 'https://animesaturn.example';
  const visits = [];
  const registry = createDomainRegistry(async url => {
    visits.push(url);
    if (url === defaults.saturn + '/rss/episodes') throw new Error('ENOTFOUND');
    if (url === 'https://www.animesaturn.me/') return { status: 200, text:
      '<a href="https://unrelated.example/">Social</a><a href="' + updated + '/">Catalogo</a>' };
    if (url === updated + '/rss/episodes') return { status: 200, text: '<rss version="2.0"><channel><item><link>/episode/test/ep-1</link></item></channel></rss>' };
    return { status: 200, text: 'Sito in vendita' };
  }, {}, () => {});
  assert.equal((await registry.check('saturn')).origin, updated);
  await assert.rejects(registry.check('saturn', { candidate: 'https://animesaturn.invalid' }));
  assert.equal(registry.state.saturn.origin, updated);
  assert(!visits.some(url => url.includes('unrelated')));
});

test('un controllo fallito mantiene il dominio precedentemente salvato', async () => {
  const origin = 'https://animeunity.example';
  const registry = createDomainRegistry(async () => ({ status: 200, text: '<html>Home</html>', headers: {} }),
    { unity: origin }, () => assert.fail('Salvataggio inatteso'));
  const status = await registry.check('unity');
  assert.equal(status.ok, false);
  assert.equal(status.origin, origin);
});
