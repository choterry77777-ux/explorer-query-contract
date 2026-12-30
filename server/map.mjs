import { getNamedType, isNonNullType } from 'graphql'
import { ensure, checkLimit } from './errors.mjs'
import { address, hex, int, label, integerText } from './network.mjs'
import { eventID } from './cursor.mjs'

const addressSource = Object.freeze({
  signerAddress: 'signer',
  fromAddress: 'from_account',
  toAddress: 'to_account',
  ownerAddress: 'owner',
  adminAddress: 'admin',
  freezerAddress: 'freezer',
  accountAddress: 'account_id',
})
const labels = new Set(['section', 'method', 'kind', 'asset'])
function scalar(hrp, type, key, value) {
  if (value === null) {
    ensure(!isNonNullType(type))
    return null
  }
  ensure(value !== undefined)
  switch (getNamedType(type).name) {
    case 'Hash':
    case 'AccountID':
      ensure(hex(value))
      break
    case 'Address':
      ensure(hex(value))
      return address(hrp, value)
    case 'Int':
      ensure(int(value))
      break
    case 'ID':
      ensure(eventID(value))
      break
    case 'IntegerString':
      ensure(integerText(value))
      break
    case 'Instant': {
      ensure(value instanceof Date && Number.isFinite(value.getTime()))
      const iso = value.toISOString()
      ensure(iso.length === 24)
      return iso
    }
    case 'Boolean':
      ensure(typeof value === 'boolean')
      break
    case 'JSONText':
    case 'String': {
      ensure(typeof value === 'string' && value.isWellFormed())
      const max = key === 'args' || key === 'details' ? 16384 : labels.has(key) ? 128 : 1024
      checkLimit(Buffer.byteLength(value), max, 'RESULT_LIMIT', 'fieldBytes', 422)
      if (labels.has(key)) ensure(label(value))
      break
    }
    default:
      ensure(false)
  }
  return value
}

// Only selected fields are converted. The 1,025/16,385-character probes
// bound work without rejecting a sibling because of an unselected field.
export function mapRow(config, plan, row) {
  const out = Object.create(null)
  const type = plan.list ? getNamedType(plan.type.getFields().nodes.type) : plan.type
  const defs = type.getFields()
  for (const key of plan.fields) {
    const column =
      addressSource[key] ??
      (key === 'index' ? 'extrinsic_index' : key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()))
    out[key] = scalar(config.hrp, defs[key].type, key, row[column])
  }
  return out
}
