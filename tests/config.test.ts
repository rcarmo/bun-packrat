import { afterEach, describe, expect, test } from 'bun:test';
import { loadConfig } from '../src/config.js';

const original = process.env.PACKRAT_HTML_COMPRESSION;
afterEach(() => {
  if (original == null) delete process.env.PACKRAT_HTML_COMPRESSION;
  else process.env.PACKRAT_HTML_COMPRESSION = original;
});

describe('capture body compression configuration', () => {
  test('defaults new bodies to automatic advantageous zstd', () => {
    delete process.env.PACKRAT_HTML_COMPRESSION;
    expect(loadConfig().htmlCompression).toBe('auto');
  });

  test('accepts none and auto but rejects legacy write-only gzip policy', () => {
    process.env.PACKRAT_HTML_COMPRESSION = 'none';
    expect(loadConfig().htmlCompression).toBe('none');
    process.env.PACKRAT_HTML_COMPRESSION = 'auto';
    expect(loadConfig().htmlCompression).toBe('auto');
    process.env.PACKRAT_HTML_COMPRESSION = 'gzip';
    expect(() => loadConfig()).toThrow('must be "none" or "auto"');
  });
});

function mcpConfig(env: Record<string, string> = {}) {
  const overrides = {
    PACKRAT_MCP_ENABLED: '1', PACKRAT_BASE_URL: 'https://archive.example',
    PACKRAT_MCP_HOST: '', PACKRAT_MCP_PORT: '', PACKRAT_MCP_BASE_URL: '', ...env,
  };
  const original = Object.keys(overrides).map(key => [key, process.env[key]] as const);
  try {
    Object.assign(process.env, overrides);
    return loadConfig().mcp;
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('MCP listener configuration', () => {
  test('preserves the shared listener by default and ignores bind settings when disabled', () => {
    expect(mcpConfig()?.listen).toBeNull();
    expect(mcpConfig()?.origin.href).toBe('https://archive.example/');
    expect(mcpConfig({ PACKRAT_MCP_ENABLED: '0', PACKRAT_MCP_PORT: 'invalid' })).toBeNull();
  });

  test('defaults the dedicated port or address when only one is configured', () => {
    const portOnly = mcpConfig({ PACKRAT_MCP_PORT: '8500' });
    expect(portOnly?.listen).toEqual({ hostname: '127.0.0.1', port: 8500 });
    expect(portOnly?.origin.href).toBe('http://127.0.0.1:8500/');
    const ipv6 = mcpConfig({ PACKRAT_MCP_HOST: '[::1]' });
    expect(ipv6?.listen).toEqual({ hostname: '::1', port: 3048 });
    expect(ipv6?.origin.href).toBe('http://[::1]:3048/');
  });

  test('requires an advertised origin for wildcard binds and validates address, origin and port', () => {
    expect(() => mcpConfig({ PACKRAT_MCP_HOST: '0.0.0.0' })).toThrow('PACKRAT_MCP_BASE_URL');
    expect(() => mcpConfig({ PACKRAT_MCP_HOST: '::' })).toThrow('PACKRAT_MCP_BASE_URL');
    expect(() => mcpConfig({ PACKRAT_MCP_HOST: 'http://localhost' })).toThrow('PACKRAT_MCP_HOST');
    expect(() => mcpConfig({ PACKRAT_MCP_PORT: '65536' })).toThrow('PACKRAT_MCP_PORT');
    expect(() => mcpConfig({ PACKRAT_MCP_BASE_URL: 'https://mcp.example/mcp' })).toThrow('PACKRAT_MCP_BASE_URL');
    const config = mcpConfig({ PACKRAT_MCP_HOST: '::', PACKRAT_MCP_BASE_URL: 'https://mcp.example' });
    expect(config?.origin.href).toBe('https://mcp.example/');
    expect(config?.archiveOrigin.href).toBe('https://archive.example/');
  });
});
