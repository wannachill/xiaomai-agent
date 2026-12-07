#!/usr/bin/env node
import { createServer } from 'node:http'

// 假的转写服务：只为验证 BFF 的转发与页面链路，不做任何识别。
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const ct = req.headers['content-type'] || ''
  const hasFile = body.includes('filename=') && body.includes('name="file"')
  console.log('mock-asr 收到：' + body.length + ' 字节，content-type=' + ct.slice(0, 30) + '，含 file 字段=' + hasFile)
  if (!hasFile) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: 'no file' }))
  }
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ text: '刚喂了90毫升奶粉' }))
})
server.listen(8799, '127.0.0.1', () => console.log('mock-asr 监听 8799'))
