/** Lo que un módulo importa de la base. Lo que no está aquí no es contrato. */
export { readModuleConfig, databaseUrl, httpsOrigin, readTenantPattern, tenantOrigin, TENANT_SLUG, type Environment, type ModuleInstances, type TenantPattern } from './config'
export { createRouteTable, BASE_ROUTES, CLIENT_DOOR_ROUTE, MODULE_HEADERS, type Method, type RouteDef, type RouteParams, type Resolution, type RouteTable } from './routes'
export { json, jsonError, readJson, isUuid, withModule, ModuleHttpError, Conflict, type ModuleDeps, type RouteRequirements } from './http'
export { moduleSession, readBearer, ModuleAuthError, STATE_MAX_AGE_S, type ModuleSession, type ModuleAuthCode, type ModuleState, type SessionConfig } from './session'
export { verifyModuleToken, peekModuleToken, readKeySet, TokenError, MODULE_TOKEN_CONTRACT, MODULE_TOKEN_TYPE, KEYS_PATH, MAX_TOKEN_LIFE_S, type ModuleTokenClaims, type KeyCache, type VerifyOptions } from './token'
export { createModuleDeps, pimiaTransport } from './deps'
export { createModuleServer, healthz, MAX_BODY_BYTES, type Handler, type HandlersFor, type ModuleDefinition, type BaseHandlers } from './server'
export { startModule, CANCELLED, type StartOptions } from './start'
export { readManifest, SCOPE, type Manifest, type Screen } from './manifest'
export { modulePool, closeModulePool, configureStore, scopeOf, isUniqueViolation, type Scope } from './store'
export { readMigrations, migrate, readApplied, checkHistory, MigrationError, sha256, BASE_HISTORY, type Migration, type AppliedMigration, type HistoryResult, type MigrateResult, type MigrateOptions } from './migrations'
export { BASE_MIGRATIONS } from './base-migrations'
export { createDiagnostics, type DiagnosticsOptions } from './diagnostics'
export { loadUi, readHostOrigins, frameAncestors, type Ui } from './ui'
export {
  createClientDoor, checkClientDoor, identifyClient, normalizePhone, ClientDoorError, MAX_CLIENT_QUERIES, MAX_ANSWER_BYTES,
  type ClientDoor, type ClientQuery, type ClientAudience, type ClientAnswer, type ClientQueryArgument, type ClientDatabase, type ClientIdentity,
  type AnyoneContext, type ConnectionContext, type CustomerContext, type CustomerCandidate, type CandidatesContext, type ClientDoorOptions,
} from './client-door'
export { createClientKey, listClientKeys, revokeClientKey, ClientKeyError, type ClientKeyRow } from './client-keys'
