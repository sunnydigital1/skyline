// Stand-in for @forge/bridge in local mock builds only (vite --mode mock).
// The real bridge refuses to load outside Atlassian products.
export const requestJira = async () => { throw new Error('requestJira is not available in mock mode') }
export const view = { getContext: async () => ({ extension: { project: { key: 'PAY' } } }) }
export const router = { open: async () => {}, navigate: async () => {} }
// Rovo: in the preview, "opening" the agent just records the request so it can be checked.
export const rovo = {
  // ?norovo previews a site without Rovo.
  isEnabled: async () => !new URLSearchParams(location.search).has('norovo'),
  open: async (payload) => {
    window.__rovoOpened = payload
    console.info('rovo.open', payload)
  },
}

// Teamwork Graph: the preview uses mock delivery data from mock.js instead.
export const requestTeamworkGraph = async () => ({ data: null, errors: [{ message: 'Not available in the preview' }] })
