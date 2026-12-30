import { once } from 'node:events'
import { configure } from './config.mjs'
import { database } from './database.mjs'
import { httpService } from './http.mjs'

async function start() {
  const config = configure(process.env)
  const db = database(config)
  const server = httpService(config, db)
  try {
    await db.ready()
    server.listen(config.port, config.host)
    await once(server, 'listening')
  } catch (error) {
    await db.close()
    throw error
  }
  console.log(
    'Explorer GraphQL ready on port ' + server.address().port + ' (' + config.hrp + '). POST /graphql',
  )
  let closing = false
  function close() {
    if (closing) return
    closing = true
    const deadline = setTimeout(() => server.closeAllConnections(), 6000)
    server.close(async () => {
      clearTimeout(deadline)
      try {
        await db.close()
      } catch {
        process.exitCode = 1
      }
    })
  }
  process.on('SIGTERM', close)
  process.on('SIGINT', close)
  server.on('error', () => {
    process.exitCode = 1
    close()
  })
}
start().catch(() => {
  console.error(
    'Startup failed. Check configuration, bind address, PostgreSQL 16 reader, indexes and genesis.',
  )
  process.exitCode = 1
})
