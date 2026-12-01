import { safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './store'

type SecretMap = Record<string, string>

function secretsFile(): string {
  return join(dataDir(), 'secrets.json')
}

function readSecrets(): SecretMap {
  const file = secretsFile()
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as SecretMap
  } catch {
    return {}
  }
}

function writeSecrets(map: SecretMap): void {
  writeFileSync(secretsFile(), JSON.stringify(map), 'utf-8')
}

export function setApiKey(providerId: string, apiKey: string): void {
  const map = readSecrets()
  if (!apiKey.trim()) {
    delete map[providerId]
    writeSecrets(map)
    return
  }
  if (safeStorage.isEncryptionAvailable()) {
    map[providerId] = `enc:${safeStorage.encryptString(apiKey.trim()).toString('base64')}`
  } else {
    map[providerId] = `raw:${Buffer.from(apiKey.trim(), 'utf-8').toString('base64')}`
  }
  writeSecrets(map)
}

export function getApiKey(providerId: string): string {
  const value = readSecrets()[providerId]
  if (!value) return ''
  try {
    if (value.startsWith('enc:')) {
      return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'))
    }
    if (value.startsWith('raw:')) {
      return Buffer.from(value.slice(4), 'base64').toString('utf-8')
    }
  } catch {
    return ''
  }
  return ''
}

export function hasApiKey(providerId: string): boolean {
  return getApiKey(providerId).length > 0
}
