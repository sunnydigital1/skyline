import Resolver from '@forge/resolver'
import { cityOverview, buildingReport, recentChanges, findBlockers, commentOnIssue, deliveryStatus } from './planner/actions.js'

/**
 * Backend functions for Skyline.
 *
 * The city view reads Jira directly from the browser with requestJira. The backend holds the
 * City Planner's actions (Rovo agent and MCP tools); see src/planner.
 */
const resolver = new Resolver()

resolver.define('ping', () => ({ ok: true, at: new Date().toISOString() }))

export const handler = resolver.getDefinitions()

// Rovo actions receive (payload, context); payload holds the inputs the agent filled in.
export const getCityOverview = (payload, context) => cityOverview(payload, context)
export const getBuildingReport = (payload, context) => buildingReport(payload, context)
export const getDeliveryStatus = (payload, context) => deliveryStatus(payload, context)
export const getRecentChanges = (payload) => recentChanges(payload)
export const getBlockers = (payload) => findBlockers(payload)
export const addIssueComment = (payload) => commentOnIssue(payload)
