import bech from 'bech32'
import { requireValue } from './errors.mjs'

const { bech32m } = bech
export const networks = Object.freeze({
  mainnet: Object.freeze({
    hrp: 'mfcx',
    genesis: '0x1a468127d7396489006914e0b82cbf7638f0447b044b41e0b64a456e1be2be7e',
  }),
  testnet2: Object.freeze({
    hrp: 'tmfcx',
    genesis: '0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a',
  }),
})

export const hex = (x) => typeof x === 'string' && /^0x[0-9a-f]{64}$/.test(x)
export const int = (x) => Number.isInteger(x) && x >= 0 && x <= 2147483647
export const integerText = (x) => typeof x === 'string' && /^(?:0|-?[1-9][0-9]{0,77})$/.test(x)
export const label = (x) =>
  typeof x === 'string' &&
  x.isWellFormed() &&
  x.length > 0 &&
  Buffer.byteLength(x) <= 128 &&
  !/\p{Cc}/u.test(x)

export function address(hrp, id) {
  requireValue(hex(id))
  const bytes = Buffer.from('00' + id.slice(2), 'hex')
  return bech32m.encode(hrp, bech32m.toWords(bytes))
}
export function account(hrp, value) {
  if (hex(value)) return value
  requireValue(
    typeof value === 'string' &&
      value.length === hrp.length + 60 &&
      value.startsWith(hrp + '1') &&
      /^[a-z0-9]+$/.test(value),
  )
  const decoded = bech32m.decodeUnsafe(value)
  requireValue(decoded?.prefix === hrp)
  const bytes = bech32m.fromWordsUnsafe(decoded.words)
  requireValue(bytes?.length === 33 && bytes[0] === 0)
  const id = '0x' + Buffer.from(bytes.slice(1)).toString('hex')
  requireValue(address(hrp, id) === value)
  return id
}
