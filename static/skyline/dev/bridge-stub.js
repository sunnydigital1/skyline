// Stand-in for @forge/bridge in local mock builds only (vite --mode mock).
// The real bridge refuses to load outside Atlassian products.
export const requestJira = async () => { throw new Error('requestJira is not available in mock mode') }
export const view = { getContext: async () => ({ extension: { project: { key: 'PAY' } } }) }
export const router = { open: async () => {}, navigate: async () => {} }
