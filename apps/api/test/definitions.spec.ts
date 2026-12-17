import { connectionString, render, renderService } from '../src/services/definition';
import { DefinitionError, DefinitionRegistry, loadDefinitions, parseDefinition, defaultServicesDir } from '../src/services/registry';

const GOOD = `
id: demo
name: Demo
category: relational
image: demo/demo
versions: ["2", "1"]
defaultVersion: "2"
port: 5000
rootUser: root
database: true
dataPath: /var/lib/demo
env:
  ROOT_PW: "\${rootPassword}"
  DB: "\${database}"
healthcheck:
  test: ["CMD-SHELL", "demo-ping"]
resources: { memoryMb: 256, minMemoryMb: 128 }
connection: { template: "demo://\${user}:\${password}@\${host}:\${port}/\${database}", envName: DEMO_URL }
capabilities: { users: sql, backup: logical }
`;
const mutate = (from: string, to: string) => GOOD.replace(from, to);

describe('shipped service definitions', () => {
  const defs = loadDefinitions(defaultServicesDir());
  it('provides the nine database engines', () => {
    expect(defs.map((d) => d.id).sort()).toEqual(['clickhouse', 'elasticsearch', 'mariadb', 'mongodb', 'mysql', 'opensearch', 'postgres', 'redis', 'valkey']);
    expect(new DefinitionRegistry().get('postgres').name).toBe('PostgreSQL');
  });
  it.each(defs.map((d) => [d.id, d] as const))('%s renders a complete container spec', (_id, d) => {
    const r = renderService(d, d.defaultVersion, { rootPassword: 'Secret-Pass-123', database: 'appdb', name: 'x' });
    expect(r.image).toBe(`${d.image}:${d.defaultVersion}`);
    expect(JSON.stringify(r)).toContain('Secret-Pass-123'); expect(JSON.stringify(r)).not.toMatch(/\$\{/); // no unresolved placeholders
    expect(r.healthcheck.test[0]).toMatch(/^CMD(-SHELL)?$/); expect(d.resources.memoryMb).toBeGreaterThanOrEqual(d.resources.minMemoryMb);
    if (d.database) expect(JSON.stringify(r.env)).toContain('appdb');
  });
  it.each(defs.map((d) => [d.id, d] as const))('%s builds a connection string for its protocol', (_id, d) => {
    const c = connectionString(d, { user: 'u', password: 'p@ss/w:rd', host: 'db-x', port: d.port, database: 'appdb' });
    expect(c).toContain('db-x'); expect(c).not.toContain('p@ss/w:rd'); expect(c).toContain(encodeURIComponent('p@ss/w:rd')); // special characters never break the URL
  });
  it('declares honest capabilities: volume backup engines have no logical dump, SQL engines manage users', () => {
    const by = Object.fromEntries(defs.map((d) => [d.id, d.capabilities]));
    expect(by.postgres).toEqual({ users: 'sql', backup: 'logical' }); expect(by.redis).toEqual({ users: 'none', backup: 'volume' }); expect(by.elasticsearch.backup).toBe('volume');
  });
});

describe('parseDefinition', () => {
  it('accepts a valid definition', () => { expect(parseDefinition(GOOD, 'demo.yaml').id).toBe('demo'); });
  it.each([
    ['unknown field', GOOD + 'extra: 1\n', /extra/i],
    ['bad id', mutate('id: demo', 'id: Demo!'), /id/],
    ['default not in versions', mutate('defaultVersion: "2"', 'defaultVersion: "9"'), /defaultVersion/],
    ['duplicate versions', mutate('["2", "1"]', '["2", "2"]'), /duplicate/],
    ['unknown template variable', mutate('${database}"\nhealthcheck', '${secret}"\nhealthcheck'), /unknown variable/],
    ['no root password reaches the engine', mutate('ROOT_PW: "${rootPassword}"', 'ROOT_PW: "fixed"'), /rootPassword/],
    ['database flag without ${database}', mutate('DB: "${database}"', 'DB: "x"'), /database/],
    ['bad healthcheck shape', mutate('["CMD-SHELL", "demo-ping"]', '["demo-ping", "x"]'), /CMD/],
    ['image with a tag or spaces', mutate('image: demo/demo', 'image: "demo/demo:latest x"'), /image/],
    ['min memory above default', mutate('minMemoryMb: 128', 'minMemoryMb: 999'), /minMemoryMb/],
    ['bad capability', mutate('users: sql', 'users: root'), /users/],
    ['malformed placeholder', mutate('"demo-ping"', '"demo-${ping"'), /malformed|unknown/],
  ])('rejects %s', (_n, text, re) => { expect(() => parseDefinition(text, 'demo.yaml')).toThrow(DefinitionError); expect(() => parseDefinition(text, 'demo.yaml')).toThrow(re); });
  it('names the file and rejects invalid YAML', () => { expect(() => parseDefinition('id: [unclosed', 'broken.yaml')).toThrow(/broken\.yaml.*not valid YAML/); expect(() => parseDefinition('- just\n- a list\n', 'x.yaml')).toThrow(DefinitionError); });
});

describe('render', () => {
  it('substitutes and encodes only what is asked', () => {
    expect(render('a-${name}-b', { name: 'x' })).toBe('a-x-b'); expect(render('${user}:${password}', { user: 'a b', password: 'c/d' }, { encode: ['user', 'password'] })).toBe('a%20b:c%2Fd');
    expect(render('${port}', { port: 5432 })).toBe('5432'); expect(render('$HOME ${name}', { name: 'x' })).toBe('$HOME x'); // shell variables are left alone
  });
  it('a missing value is an error, never an empty string', () => { expect(() => render('${password}', {})).toThrow(/Missing value for \$\{password\}/); });
  it('refuses a version the definition does not list', () => {
    const d = parseDefinition(GOOD, 'demo.yaml');
    expect(() => renderService(d, '3', { rootPassword: 'x', name: 'n' })).toThrow(/not available/); expect(renderService(d, '1', { rootPassword: 'pw', database: 'db', name: 'n' }).env).toEqual({ ROOT_PW: 'pw', DB: 'db' });
  });
});
