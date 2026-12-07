/**
 * 最小 WebSocket 服务端（RFC 6455，够用就好）。
 *
 * 为什么不用 ws 包：这个仓库连 package.json 都没有，所有脚本跑在裸 Node 上。
 * 为一个单向的音频流引入一棵依赖树不划算，协议里我们要的只有四件事：
 * 握手、收二进制帧、发文本帧、关连接。
 *
 * 支持的：GET upgrade、text(0x1)、binary(0x2)、continuation(0x0)、close(0x8)、ping(0x9)、pong(0xA)。
 * 不支持也不打算支持：扩展协商（permessage-deflate）、服务端主动分片大消息。
 */
import { createHash } from 'node:crypto'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function encodeFrame (opcode, payload) {
  const len = payload.length
  let header
  if (len < 126) {
    header = Buffer.alloc(2)
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  header[0] = 0x80 | opcode
  return Buffer.concat([header, payload])
}

/**
 * 把一个已升级的 socket 包成「有 onMessage/onClose 的小对象」。
 * 分片帧按 opcode 0 累积，收齐 fin=1 再回调——浏览器小帧一般不分片，但别假设。
 */
export function wrapSocket (socket) {
  let buffer = Buffer.alloc(0)
  let fragOpcode = 0
  let fragParts = []
  let closed = false

  const handlers = { message: [], close: [] }
  const api = {
    get closed () { return closed },
    send (data) {
      if (closed) return false
      const isBuffer = Buffer.isBuffer(data)
      const payload = isBuffer ? data : Buffer.from(String(data), 'utf8')
      try {
        socket.write(encodeFrame(isBuffer ? 0x2 : 0x1, payload))
        return true
      } catch {
        closed = true
        return false
      }
    },
    close (code = 1000, reason = '') {
      if (closed) return
      closed = true
      const body = Buffer.alloc(2 + Buffer.byteLength(reason))
      body.writeUInt16BE(code, 0)
      body.write(reason, 2)
      try { socket.write(encodeFrame(0x8, body)) } catch {}
      socket.end()
    },
    on (event, fn) { handlers[event]?.push(fn); return api },
  }

  const emit = (event, arg) => { for (const fn of handlers[event] || []) fn(arg) }

  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    // 一个 TCP 包里可能挤着好几个帧，能解多少解多少
    for (;;) {
      if (buffer.length < 2) return
      const fin = (buffer[0] & 0x80) !== 0
      const opcode = buffer[0] & 0x0f
      const masked = (buffer[1] & 0x80) !== 0
      let len = buffer[1] & 0x7f
      let offset = 2
      if (len === 126) {
        if (buffer.length < 4) return
        len = buffer.readUInt16BE(2)
        offset = 4
      } else if (len === 127) {
        if (buffer.length < 10) return
        len = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      const maskLen = masked ? 4 : 0
      if (buffer.length < offset + maskLen + len) return
      let payload = buffer.subarray(offset + maskLen, offset + maskLen + len)
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4)
        const copy = Buffer.allocUnsafe(len)
        for (let i = 0; i < len; i++) copy[i] = payload[i] ^ mask[i & 3]
        payload = copy
      }
      buffer = buffer.subarray(offset + maskLen + len)

      if (opcode === 0x9) { // ping → pong，带同样的载荷
        try { socket.write(encodeFrame(0xA, payload)) } catch {}
        continue
      }
      if (opcode === 0xA) continue
      if (opcode === 0x8) {
        api.close(1000)
        emit('close', { code: 1000 })
        return
      }
      if (opcode === 0x0) {
        fragParts.push(payload)
      } else {
        fragOpcode = opcode
        fragParts = [payload]
      }
      if (!fin) continue
      const whole = Buffer.concat(fragParts)
      fragParts = []
      if (fragOpcode === 0x1) emit('message', { text: whole.toString('utf8'), binary: false })
      else emit('message', { data: whole, binary: true })
    }
  })

  socket.on('close', () => {
    if (closed) return
    closed = true
    emit('close', { code: 1006 })
  })
  socket.on('error', () => {
    if (closed) return
    closed = true
    emit('close', { code: 1006 })
  })

  return api
}

/** 在 http server 的 'upgrade' 事件里调用；路径不匹配返回 false，交给别的处理器 */
export function handleUpgrade (req, socket, pathname, onOpen) {
  const url = (req.url || '').split('?')[0]
  if (url !== pathname) return false
  const key = req.headers['sec-websocket-key']
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
    socket.destroy()
    return true
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n',
  )
  socket.setNoDelay(true)
  onOpen(wrapSocket(socket))
  return true
}
