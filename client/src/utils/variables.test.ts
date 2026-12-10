import { describe, it, expect, vi } from 'vitest';
import { resolveDynamicVars, resolveAllVariables, variableLookup, resolveWithSource } from './variables';
import { useConsoleStore } from '../store/consoleStore';

vi.mock('../store/environmentStore', () => {
  const v = (key: string, value: string, extra = {}) => ({ key, currentValue: value, enabled: true, ...extra });
  return {
    useEnvironmentStore: {
      getState: vi.fn(() => ({
        environments: [{ _id: 'env1', variables: [
          v('Urlpop', 'https://{{gateway}}/endpoint'),
          v('lvl1', '{{lvl2}}/one'), v('lvl2', '{{lvl3}}/two'), v('lvl3', 'three'),
          v('a', '{{b}}'), v('b', '{{a}}'),
          v('self', 'x{{self}}'),
          v('shared', 'env-shared'),
          v('withGuid', 'id-{{$guid}}'), v('hasSecret', 'Bearer {{tok}}'),
          v('fromProfile', '{{who}}@{{gateway}}'),
          ...Array.from({ length: 12 }, (_, i) => v(`deep${i}`, i === 11 ? 'bottom' : `{{deep${i + 1}}}`)),
        ] }],
        activeEnvironmentId: 'env1',
        globalEnvironment: { variables: [v('globalKey', 'globalVal'), v('gateway', 'gw.test'), v('tok', 's3cret', { isSecret: true })] },
        userProfileVariables: [{ key: 'profileKey', value: 'profileVal', enabled: true }, { key: 'who', value: 'me', enabled: true }],
      }))
    }
  };
});

vi.mock('../store/collectionStore', () => ({
  useCollectionStore: {
    getState: vi.fn(() => ({
      collections: [{ _id: 'col1', variables: [{ key: 'colKey', value: 'colVal', enabled: true }, { key: 'gateway', value: 'col-gw.test', enabled: true }, { key: 'shared', value: 'col-shared', enabled: true }] }]
    }))
  }
}));

describe('variables', () => {
  it('resolves dynamic vars', () => {
    const text = 'hello {{$timestamp}}';
    const result = resolveDynamicVars(text);
    expect(result).not.toContain('{{$timestamp}}');
    expect(parseInt(result.split(' ')[1])).toBeGreaterThan(1000000);
  });

  it('resolves all variables', () => {
    const text = 'hello {{globalKey}} {{profileKey}} {{colKey}}';
    const result = resolveAllVariables(text, 'col1');
    expect(result).toBe('hello globalVal profileVal colVal');
  });

  it('[NESTED-VARS] resolves a variable whose value holds another variable, across scopes', () => {
    expect(resolveAllVariables('{{Urlpop}}')).toBe('https://gw.test/endpoint');
    expect(resolveAllVariables('{{fromProfile}}')).toBe('me@gw.test');
  });

  it('[NESTED-VARS] a nested reference uses the same precedence as a top-level one', () => {
    // The collection's gateway overrides the global one, also inside Urlpop's value.
    expect(resolveAllVariables('{{Urlpop}}', 'col1')).toBe('https://col-gw.test/endpoint');
    expect(resolveAllVariables('{{Urlpop}}', undefined, { gateway: 'iter.test' })).toBe('https://iter.test/endpoint');
    expect(resolveAllVariables('{{Urlpop}}', undefined, undefined, new Map([['gateway', 'local.test']]))).toBe('https://local.test/endpoint');
  });

  it('[NESTED-VARS] resolves three levels and dynamic variables inside values', () => {
    expect(resolveAllVariables('{{lvl1}}')).toBe('three/two/one');
    expect(resolveAllVariables('{{withGuid}}')).toMatch(/^id-[0-9a-f-]{36}$/);
  });

  it('[NESTED-VARS] a cycle or a too-deep chain does not hang: the token stays and the app Console warns', () => {
    expect(resolveAllVariables('{{a}}')).toBe('{{a}}');
    expect(resolveAllVariables('{{self}}')).toBe('x{{self}}');
    const warns = () => useConsoleStore.getState().logs.filter((l) => l.type === 'warn').map((l) => l.message).join('\n');
    expect(warns()).toContain('a → b → a');
    expect(resolveAllVariables('{{deep0}}')).toMatch(/\{\{deep\d+\}\}/);
    expect(warns()).toContain('nested more than 10 levels');
  });

  it('[NESTED-VARS-UX] resolveWithSource includes the collection scope, in the same precedence as sending', () => {
    // profile > environment > collection > global
    expect(resolveWithSource('gateway', 'col1').map((h) => `${h.scope}:${h.value}`)).toEqual(['collection:col-gw.test', 'global:gw.test']);
    expect(resolveWithSource('colKey', 'col1')[0]).toMatchObject({ scope: 'collection', value: 'colVal', secret: false });
    expect(resolveWithSource('who', 'col1').map((h) => h.scope)).toEqual(['profile']);
  });

  it('[VAR-PRECEDENCE] the environment beats the collection, which beats globals (Postman)', () => {
    expect(resolveAllVariables('{{shared}}', 'col1')).toBe('env-shared');
    expect(variableLookup('col1')('shared')).toBe('env-shared');
    expect(resolveWithSource('shared', 'col1').map((h) => `${h.scope}:${h.value}`)).toEqual(['environment:env-shared', 'collection:col-shared']);
  });

  it('[NESTED-VARS] keep() leaves a nested secret written as {{name}}; variableLookup gives the winning value', () => {
    expect(resolveAllVariables('{{hasSecret}}', undefined, undefined, undefined, { keep: (n: string) => n === 'tok' })).toBe('Bearer {{tok}}');
    expect(resolveAllVariables('{{hasSecret}}')).toBe('Bearer s3cret');
    expect(variableLookup('col1')('gateway')).toBe('col-gw.test');
    expect(variableLookup()('nope')).toBeUndefined();
  });
});
