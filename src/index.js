import Resolver from '@forge/resolver';

/**
 * Backend functions for Skyline.
 *
 * The city view reads Jira directly from the browser with requestJira, so the backend is
 * small for now. The City Planner agent (Rovo) and MCP tools will add their actions here.
 */
const resolver = new Resolver();

resolver.define('ping', () => ({ ok: true, at: new Date().toISOString() }));

export const handler = resolver.getDefinitions();
