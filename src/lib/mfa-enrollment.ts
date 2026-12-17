import type { SupabaseClient } from '@supabase/supabase-js'
import { assertM05Uuid, generateM05IdempotencyKey } from './privacy-portability'
import { assertNoSecretOrPii } from './master-operations-m05'

export type MfaEnrollmentFlow = 'initial_provisioning' | 'authorized_recovery'

export type StaffMfaStatus =
  | 'not_applicable'
  | 'pending_initial_enrollment'
  | 'enrolled'
  | 'recovery_pending_reenroll'

export type OldFactorsResetStatus =
  | 'not_needed'
  | 'pending_admin_reset'
  | 'in_progress'
  | 'completed'
  | 'failed_retryable'

export type PlatformStaffRole = 'MASTER' | 'SUPPORT' | 'BILLING'

export interface MyMfaEnrollmentStatus {
  is_platform_staff: boolean
  is_tenant_privileged_mfa?: boolean
  tenant_mfa_status?: StaffMfaStatus
  tenant_organization_id?: string | null
  mfa_required: boolean
  staff_mfa_status: StaffMfaStatus
  session_factor_bound?: boolean
  enrollment_authorized: boolean
  authorization_expired: boolean
  authorization_id: string | null
  authorization_flow: MfaEnrollmentFlow | null
  authorization_expires_at: string | null
  recovery_request_id: string | null
  old_factors_reset_required?: boolean
  old_factors_reset_status?: OldFactorsResetStatus | null
}

export interface CompletedMfaEnrollmentResult {
  authorization_id: string
  flow_kind: MfaEnrollmentFlow
  status: 'completed'
  completed_factor_id: string
  completed_session_id?: string
  completed_auth_aal: 'aal2'
  completed_at: string
  staff_mfa_status: StaffMfaStatus
  tenant_mfa_status?: StaffMfaStatus
}

export interface PlatformStaffMfaRow {
  user_id: string
  role: PlatformStaffRole
  active: boolean
  mfa_enrollment_status: StaffMfaStatus
  mfa_enrolled_at: string | null
  mfa_recovery_request_id: string | null
  has_bound_verified_factor: boolean
  active_authorization: {
    id: string
    flow_kind: MfaEnrollmentFlow
    expires_at: string
    old_factors_reset_status: OldFactorsResetStatus
  } | null
  created_at: string
}

export interface MfaRecoveryResetResult {
  outcome: string
  authorization_id: string
  old_factors_reset_status: OldFactorsResetStatus
  deleted_factor_count: number
  preserved_out_of_scope_count?: number
  remaining_verified_old_factors?: number
  remaining_active_aal2_sessions?: number
  sessions_revocation_verified: boolean
}

export interface MfaRecoveryReconcileResult {
  authorization_id: string
  authorization_status: 'authorized' | 'expired'
  previous_reset_status: OldFactorsResetStatus
  old_factors_reset_status: OldFactorsResetStatus
  outcome:
    | 'reconciled_completed'
    | 'reconciled_failed_retryable'
    | 'reconciled_awaiting_session_expiry'
    | 'expired'
    | 'dual_approval_invalid'
    | string
  observed_deleted_factor_count: number
  remaining_verified_old_factors: number
  remaining_active_aal2_sessions: number
  sessions_revocation_verified: boolean
  reconciled_by: string
  reconciled_at: string
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALID_STAFF_MFA_STATUSES = new Set<StaffMfaStatus>([
  'not_applicable',
  'pending_initial_enrollment',
  'enrolled',
  'recovery_pending_reenroll',
])
const VALID_FLOWS = new Set<MfaEnrollmentFlow>([
  'initial_provisioning',
  'authorized_recovery',
])
const VALID_RESET_STATUSES = new Set<OldFactorsResetStatus>([
  'not_needed',
  'pending_admin_reset',
  'in_progress',
  'completed',
  'failed_retryable',
])
const VALID_STAFF_ROLES = new Set<PlatformStaffRole>(['MASTER', 'SUPPORT', 'BILLING'])
const BASE32_SECRET_REGEX = /^[A-Z2-7]{16,128}$/
const SVG_DATA_URL_PREFIX_REGEX = /^data:image\/svg\+xml(?:;(?:charset=)?utf-8)?,/i
const FORBIDDEN_SVG_PATTERN = /(<script|<foreignobject|<iframe|<object|<embed|<image|javascript:|vbscript:|data:text\/html|https?:\/\/|\bxlink:href\b|\bhref\s*=|\bon[a-z]+\s*=|url\s*\(|@import)/i
const STANDARD_SVG_XMLNS_REGEX = /\bxmlns\s*=\s*(?:"http:\/\/www\.w3\.org\/2000\/svg"|'http:\/\/www\.w3\.org\/2000\/svg')/gi

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim())
}

export function authorizationScopeTag(authorizationId: string): string {
  const clean = assertM05Uuid(authorizationId, 'Autorização MFA')
  return `[auth:${clean.slice(0, 8).toLowerCase()}]`
}

export function buildScopedTotpFriendlyName(
  flow: MfaEnrollmentFlow,
  authorizationId: string,
): string {
  const tag = authorizationScopeTag(authorizationId)
  return flow === 'authorized_recovery'
    ? `Corsys Tronco Digital (Recuperação) ${tag}`
    : `Corsys Tronco Digital ${tag}`
}

export function isUnverifiedFactorOwnedByAuthorization(
  factor: { id?: string; status?: string; friendly_name?: string | null },
  authorizationId: string,
  trackedFactorId?: string | null,
): boolean {
  if (!factor || factor.status !== 'unverified' || typeof factor.id !== 'string') {
    return false
  }
  if (trackedFactorId && factor.id === trackedFactorId) {
    return true
  }
  if (typeof factor.friendly_name !== 'string') {
    return false
  }
  const tag = authorizationScopeTag(authorizationId)
  return factor.friendly_name.toLowerCase().includes(tag)
}

export function describeRecoveryIneligibleReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'legacy_unverified_approval':
      return 'Registro legado sem dupla aprovação AAL2 comprovada (não autorizado automaticamente).'
    case 'unclassified_historical_record':
      return 'Registro histórico sem classificação operacional (legacy_unclassified) — não elegível para liberação automática de MFA.'
    case 'homologation_fixture':
      return 'Registro de homologação/ensaio QA (inelegível para liberação de MFA em produção).'
    case 'invalid_operational_purpose':
      return 'Finalidade operacional inválida para liberação de recadastramento MFA.'
    case 'approval_expired':
      return 'Aprovação expirada (janela máxima de 72h encerrada). Nova solicitação com dupla aprovação AAL2 é obrigatória.'
    case 'already_used':
      return 'Solicitação de recuperação já utilizada para emitir autorização de recadastramento MFA.'
    case 'superseded_by_revocation':
      return 'Recuperação superada por revogação de acesso posterior.'
    case 'unsupported_account_tier':
      return 'Nível de conta não elegível para recadastramento privilegiado de MFA.'
    case 'multi_org_identity_blocked':
      return 'Identidade vinculada a múltiplas organizações ou equipe de plataforma — fluxo individual de Administrador de Loja bloqueado por segurança global.'
    case 'target_account_ineligible':
      return 'Identidade alvo não está mais ativa/elegível (requer papel canônico ADMIN na Loja ou staff ativo).'
    case 'recovery_kind_not_mfa':
      return 'Tipo de recuperação não contempla recadastramento de MFA.'
    default:
      return 'Solicitação não elegível para liberação de recadastramento MFA.'
  }
}

export function validateMyMfaEnrollmentStatus(raw: unknown, nowMs = Date.now()): MyMfaEnrollmentStatus {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Estado de autorização MFA indisponível.')
  }
  const obj = raw as Record<string, unknown>

  if (
    typeof obj.is_platform_staff !== 'boolean'
    || typeof obj.mfa_required !== 'boolean'
    || typeof obj.enrollment_authorized !== 'boolean'
  ) {
    throw new Error('Resposta inválida de autorização MFA.')
  }

  const staffStatus = obj.staff_mfa_status
  if (typeof staffStatus !== 'string' || !VALID_STAFF_MFA_STATUSES.has(staffStatus as StaffMfaStatus)) {
    throw new Error('Estado MFA de operador não reconhecido.')
  }

  const isTenantPrivileged = obj.is_tenant_privileged_mfa === undefined
    ? false
    : typeof obj.is_tenant_privileged_mfa === 'boolean'
      ? obj.is_tenant_privileged_mfa
      : (() => { throw new Error('Estado MFA privilegiado de Loja inválido.') })()

  const tenantStatusRaw = obj.tenant_mfa_status === undefined ? 'not_applicable' : obj.tenant_mfa_status
  if (typeof tenantStatusRaw !== 'string' || !VALID_STAFF_MFA_STATUSES.has(tenantStatusRaw as StaffMfaStatus)) {
    throw new Error('Estado MFA de administrador de Loja não reconhecido.')
  }
  const tenantStatus = tenantStatusRaw as StaffMfaStatus

  const tenantOrgId = obj.tenant_organization_id === undefined || obj.tenant_organization_id === null
    ? null
    : isUuid(obj.tenant_organization_id)
      ? obj.tenant_organization_id.trim()
      : (() => { throw new Error('Organização vinculada ao estado MFA inválida.') })()

  const sessionFactorBound = obj.session_factor_bound === undefined
    ? true
    : typeof obj.session_factor_bound === 'boolean'
      ? obj.session_factor_bound
      : (() => { throw new Error('Indicador de vínculo de fator MFA inválido.') })()

  const authorizationExpired = typeof obj.authorization_expired === 'boolean'
    ? obj.authorization_expired
    : false

  const baseFields = {
    is_platform_staff: obj.is_platform_staff,
    is_tenant_privileged_mfa: isTenantPrivileged,
    tenant_mfa_status: tenantStatus,
    tenant_organization_id: tenantOrgId,
    mfa_required: obj.mfa_required,
    staff_mfa_status: staffStatus as StaffMfaStatus,
    session_factor_bound: sessionFactorBound,
  }

  if (!obj.enrollment_authorized) {
    return {
      ...baseFields,
      enrollment_authorized: false,
      authorization_expired: authorizationExpired,
      authorization_id: null,
      authorization_flow: null,
      authorization_expires_at: null,
      recovery_request_id: null,
      old_factors_reset_required: false,
      old_factors_reset_status: null,
    }
  }

  if (!isUuid(obj.authorization_id)) {
    throw new Error('Identificador de autorização MFA inválido.')
  }

  const flow = obj.authorization_flow
  if (typeof flow !== 'string' || !VALID_FLOWS.has(flow as MfaEnrollmentFlow)) {
    throw new Error('Fluxo de autorização MFA inválido.')
  }

  const expiresAt = obj.authorization_expires_at
  if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) {
    throw new Error('Validade da autorização MFA inválida.')
  }

  const rawRecoveryRequestId = obj.recovery_request_id === null || obj.recovery_request_id === undefined
    ? null
    : obj.recovery_request_id

  let validatedRecoveryRequestId: string | null = null
  if (flow === 'authorized_recovery') {
    if (!isUuid(rawRecoveryRequestId)) {
      throw new Error('Solicitação de recuperação vinculada ausente ou inválida.')
    }
    validatedRecoveryRequestId = rawRecoveryRequestId.trim()
  } else if (rawRecoveryRequestId !== null) {
    throw new Error('Provisionamento inicial não pode referenciar solicitação de recuperação.')
  }

  const oldFactorsResetRequired = obj.old_factors_reset_required === undefined
    ? false
    : typeof obj.old_factors_reset_required === 'boolean'
      ? obj.old_factors_reset_required
      : (() => { throw new Error('Estado de remoção de fatores antigos inválido.') })()

  const rawResetStatus = obj.old_factors_reset_status === undefined || obj.old_factors_reset_status === null
    ? null
    : obj.old_factors_reset_status
  if (rawResetStatus !== null && (typeof rawResetStatus !== 'string' || !VALID_RESET_STATUSES.has(rawResetStatus as OldFactorsResetStatus))) {
    throw new Error('Situação da remoção administrativa de fatores MFA inválida.')
  }

  if (Date.parse(expiresAt) <= nowMs) {
    return {
      ...baseFields,
      enrollment_authorized: false,
      authorization_expired: true,
      authorization_id: null,
      authorization_flow: null,
      authorization_expires_at: null,
      recovery_request_id: null,
      old_factors_reset_required: false,
      old_factors_reset_status: null,
    }
  }

  return {
    ...baseFields,
    enrollment_authorized: true,
    authorization_expired: false,
    authorization_id: obj.authorization_id.trim(),
    authorization_flow: flow as MfaEnrollmentFlow,
    authorization_expires_at: expiresAt,
    recovery_request_id: validatedRecoveryRequestId,
    old_factors_reset_required: oldFactorsResetRequired,
    old_factors_reset_status: rawResetStatus as OldFactorsResetStatus | null,
  }
}

// Supabase Auth's SVGo generator writes one rectangle per QR module, including
// white modules. A valid dense QR can exceed the legacy 200 KB SVG limit.
// Accept only the exact generator envelope and rebuild inert geometry locally;
// do not pass through its XML header, comments, namespaces, styles or attributes.
const SVGO_TOTP_HEADER = /^<\?xml version="1\.0"\?>\s*<!-- Generated by SVGo -->\s*<svg width="(\d{1,5})" height="(\d{1,5})"\s+xmlns="http:\/\/www\.w3\.org\/2000\/svg"\s+xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink">\s*/
const MAX_SVGO_QR_LENGTH = 3_500_000
const MAX_QR_MODULES = 177 * 177

function normalizeSvgoTotpQr(candidate: string): string {
  const header = SVGO_TOTP_HEADER.exec(candidate)
  if (!header || candidate.length > MAX_SVGO_QR_LENGTH) {
    throw new Error('Formato de QR Code local inválido.')
  }
  const width = Number(header[1])
  const height = Number(header[2])
  if (width < 1 || width !== height || !candidate.endsWith('</svg>')) {
    throw new Error('Dimensões de QR Code local inválidas.')
  }

  const end = candidate.length - '</svg>'.length
  const module = /<rect x="(\d{1,5})" y="(\d{1,5})" width="(\d{1,5})" height="(\d{1,5})" style="fill:(black|white);stroke:none"\s*\/>\s*/y
  module.lastIndex = header[0].length
  const rectangles: string[] = []

  while (module.lastIndex < end) {
    const match = module.exec(candidate)
    if (!match || module.lastIndex > end || rectangles.length >= MAX_QR_MODULES) {
      throw new Error('Conteúdo inseguro rejeitado no QR Code.')
    }
    const x = Number(match[1])
    const y = Number(match[2])
    const w = Number(match[3])
    const h = Number(match[4])
    if (w < 1 || h !== w || x + w > width || y + h > height) {
      throw new Error('Geometria de QR Code local inválida.')
    }
    rectangles.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + match[5] + '"/>')
  }

  if (!rectangles.length || module.lastIndex !== end) {
    throw new Error('QR Code do autenticador vazio ou inválido.')
  }

  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' + rectangles.join('') + '</svg>'
}

export function buildSafeTotpQrDataUrl(rawQrCode: string): string {
  if (typeof rawQrCode !== 'string' || !rawQrCode.trim()) {
    throw new Error('QR Code do autenticador indisponível.')
  }

  // Bound input before percent decoding; a URI-encoded byte can take 3 characters.
  if (rawQrCode.length > MAX_SVGO_QR_LENGTH * 3 + 100) {
    throw new Error('QR Code do autenticador excede o tamanho seguro permitido.')
  }

  let candidate = rawQrCode.trim()
  if (SVG_DATA_URL_PREFIX_REGEX.test(candidate)) {
    candidate = candidate.replace(SVG_DATA_URL_PREFIX_REGEX, '').trim()
    if (candidate.startsWith('%3C') || candidate.startsWith('%3c')) {
      try {
        candidate = decodeURIComponent(candidate).trim()
      } catch {
        throw new Error('QR Code do autenticador malformado.')
      }
    }
  }

  if (candidate.startsWith('<?xml') || candidate.startsWith('<!--')) {
    const normalized = normalizeSvgoTotpQr(candidate)
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`
  }

  if (candidate.length > 200_000) {
    throw new Error('QR Code do autenticador excede o tamanho seguro permitido.')
  }

  if (!/^<svg[\s>]/i.test(candidate) || !/<\/svg>$/i.test(candidate)) {
    throw new Error('Formato de QR Code local inválido.')
  }

  const sanitizedForCheck = candidate.replace(STANDARD_SVG_XMLNS_REGEX, '')
  if (/<[!?]|&/.test(sanitizedForCheck) || FORBIDDEN_SVG_PATTERN.test(sanitizedForCheck)) {
    throw new Error('Conteúdo inseguro rejeitado no QR Code.')
  }

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(candidate)}`
}

export function normalizeManualTotpSecret(rawSecret: string): string {
  if (typeof rawSecret !== 'string') {
    throw new Error('Chave manual do autenticador indisponível.')
  }
  const normalized = rawSecret.replace(/[\s-]+/g, '').toUpperCase().replace(/=+$/, '')
  if (!BASE32_SECRET_REGEX.test(normalized)) {
    throw new Error('Chave manual do autenticador em formato inválido.')
  }
  return normalized
}

export function formatManualTotpSecret(rawSecret: string): string {
  const normalized = normalizeManualTotpSecret(rawSecret)
  return normalized.replace(/(.{4})(?=.)/g, '$1 ')
}

export function formatAuthorizationExpiration(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp)
  if (!Number.isFinite(parsed)) return isoTimestamp
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(parsed))
  } catch {
    return isoTimestamp
  }
}

export async function readMyMfaEnrollmentStatus(
  client: SupabaseClient,
): Promise<MyMfaEnrollmentStatus> {
  if (typeof client.rpc !== 'function') {
    throw new Error('Canal RPC indisponível para verificar autorização MFA.')
  }
  const { data, error } = await client.rpc('read_my_mfa_enrollment_status')
  if (error) throw error
  return validateMyMfaEnrollmentStatus(data)
}

export async function completeMyMfaEnrollment(
  client: SupabaseClient,
  params: {
    authorizationId: string
    factorId: string
    idempotencyKey?: string
  },
): Promise<CompletedMfaEnrollmentResult> {
  const authorizationId = assertM05Uuid(params.authorizationId, 'Autorização MFA')
  const factorId = assertM05Uuid(params.factorId, 'Fator autenticador')
  const idempotencyKey = params.idempotencyKey?.trim() || generateM05IdempotencyKey('mfa-done')

  const { data, error } = await client.rpc('complete_my_mfa_enrollment_idempotent', {
    p_authorization_id: authorizationId,
    p_factor_id: factorId,
    p_idempotency_key: idempotencyKey,
  })
  if (error) throw error

  const obj = data as Record<string, unknown> | null
  if (
    !obj
    || typeof obj !== 'object'
    || obj.status !== 'completed'
    || obj.completed_auth_aal !== 'aal2'
    || obj.authorization_id !== authorizationId
    || obj.completed_factor_id !== factorId
  ) {
    throw new Error('O servidor não confirmou a conclusão do cadastro MFA em AAL2.')
  }
  return obj as unknown as CompletedMfaEnrollmentResult
}

export async function provisionPlatformStaff(
  client: SupabaseClient,
  params: {
    targetUserId: string
    role: PlatformStaffRole
    notes: string
    idempotencyKey?: string
  },
) {
  const targetUserId = assertM05Uuid(params.targetUserId, 'Usuário operador')
  if (!VALID_STAFF_ROLES.has(params.role)) {
    throw new Error('Papel operacional inválido.')
  }
  const cleanNotes = assertNoSecretOrPii(params.notes, 'Justificativa do provisionamento')
  if (cleanNotes.length < 5 || cleanNotes.length > 500) {
    throw new Error('Justificativa do provisionamento deve ter entre 5 e 500 caracteres.')
  }

  const { data, error } = await client.rpc('provision_platform_staff_idempotent', {
    p_target_user_id: targetUserId,
    p_role: params.role,
    p_notes: cleanNotes,
    p_idempotency_key: params.idempotencyKey ?? generateM05IdempotencyKey('staff-prov'),
  })
  if (error) throw error
  return data
}

export async function listPlatformStaffMfaGovernance(
  client: SupabaseClient,
  limit = 50,
): Promise<PlatformStaffMfaRow[]> {
  if (typeof client.rpc !== 'function') return []
  const { data, error } = await client.rpc('list_platform_staff_mfa_governance', {
    p_limit: limit,
  })
  if (error) throw error
  return Array.isArray(data) ? (data as PlatformStaffMfaRow[]) : []
}

export async function authorizeMfaEnrollment(
  client: SupabaseClient,
  params: {
    targetUserId: string
    flowKind: MfaEnrollmentFlow
    recoveryRequestId?: string | null
    expiresHours?: number
    notes: string
    idempotencyKey?: string
  },
) {
  const targetUserId = assertM05Uuid(params.targetUserId, 'Usuário alvo')
  const recoveryRequestId = params.recoveryRequestId
    ? assertM05Uuid(params.recoveryRequestId, 'Solicitação de recuperação')
    : null
  const cleanNotes = assertNoSecretOrPii(params.notes, 'Justificativa da autorização MFA')
  const expiresHours = params.expiresHours ?? 24

  if (params.flowKind === 'authorized_recovery' && !recoveryRequestId) {
    throw new Error('Recadastramento autorizado exige solicitação de recuperação com dupla aprovação.')
  }
  if (params.flowKind === 'initial_provisioning' && recoveryRequestId) {
    throw new Error('Provisionamento inicial não aceita solicitação de recuperação.')
  }
  if (!Number.isInteger(expiresHours) || expiresHours < 1 || expiresHours > 168) {
    throw new Error('Prazo da autorização MFA deve ficar entre 1 e 168 horas.')
  }

  const { data, error } = await client.rpc('authorize_mfa_enrollment_idempotent', {
    p_target_user_id: targetUserId,
    p_flow_kind: params.flowKind,
    p_recovery_request_id: recoveryRequestId,
    p_expires_hours: expiresHours,
    p_notes: cleanNotes,
    p_idempotency_key: params.idempotencyKey ?? generateM05IdempotencyKey('mfa-auth'),
  })
  if (error) throw error
  return data
}

export async function executeMfaRecoveryFactorReset(
  client: SupabaseClient,
  params: { authorizationId: string },
): Promise<MfaRecoveryResetResult> {
  const authorizationId = assertM05Uuid(params.authorizationId, 'Autorização MFA')
  if (typeof client.functions?.invoke !== 'function') {
    throw new Error('Serviço administrativo de remoção de fatores MFA indisponível neste cliente.')
  }

  const { data, error } = await client.functions.invoke('mfa-recovery-reset', {
    body: { authorization_id: authorizationId },
  })
  if (error) {
    throw new Error('Não foi possível concluir a remoção administrativa dos fatores antigos.')
  }
  const obj = data as Record<string, unknown> | null
  if (
    !obj
    || typeof obj !== 'object'
    || obj.outcome !== 'reset_completed'
    || obj.old_factors_reset_status !== 'completed'
    || obj.authorization_id !== authorizationId
  ) {
    throw new Error('A remoção administrativa dos fatores antigos ficou pendente ou exige nova tentativa.')
  }
  return obj as unknown as MfaRecoveryResetResult
}

export async function reconcileMfaRecoveryFactorReset(
  client: SupabaseClient,
  params: {
    authorizationId: string
    notes: string
    idempotencyKey?: string
  },
): Promise<MfaRecoveryReconcileResult> {
  const authorizationId = assertM05Uuid(params.authorizationId, 'Autorização MFA')
  const cleanNotes = assertNoSecretOrPii(params.notes, 'Justificativa da reconciliação')
  if (cleanNotes.length < 5 || cleanNotes.length > 500) {
    throw new Error('Justificativa da reconciliação deve ter entre 5 e 500 caracteres.')
  }

  const { data, error } = await client.rpc('reconcile_mfa_recovery_factor_reset_idempotent', {
    p_authorization_id: authorizationId,
    p_notes: cleanNotes,
    p_idempotency_key: params.idempotencyKey ?? generateM05IdempotencyKey('mfa-rec'),
  })
  if (error) throw error
  const obj = data as Record<string, unknown> | null
  if (!obj || typeof obj !== 'object' || obj.authorization_id !== authorizationId) {
    throw new Error('O servidor não confirmou a reconciliação da remoção de fatores MFA.')
  }
  return obj as unknown as MfaRecoveryReconcileResult
}

export async function revokeMfaEnrollmentAuthorization(
  client: SupabaseClient,
  params: {
    authorizationId: string
    reason: string
    idempotencyKey?: string
  },
) {
  const authorizationId = assertM05Uuid(params.authorizationId, 'Autorização MFA')
  const cleanReason = assertNoSecretOrPii(params.reason, 'Motivo da revogação')
  const { data, error } = await client.rpc('revoke_mfa_enrollment_authorization_idempotent', {
    p_authorization_id: authorizationId,
    p_reason: cleanReason,
    p_idempotency_key: params.idempotencyKey ?? generateM05IdempotencyKey('mfa-rev'),
  })
  if (error) throw error
  return data
}
