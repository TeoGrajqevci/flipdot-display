// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findPort, serialOf } from '../hardware/flipdot-link.js'

const device = { path: '/dev/tty.usbserial-BG00XYPR' }

test('the serial number comes from the macOS name, or is given', () => {
  assert.equal(serialOf(device), 'BG00XYPR')
  assert.equal(serialOf({ path: '/dev/ttyUSB0', serialNumber: 'ABC' }), 'ABC')
  assert.equal(serialOf({ path: '/dev/ttyUSB0' }), undefined)
})

test('finds an adapter on macOS by its name, tty or cu', () => {
  assert.equal(findPort(device, [{ path: '/dev/tty.usbserial-BG00XYPR' }]), '/dev/tty.usbserial-BG00XYPR')
  assert.equal(findPort(device, [{ path: '/dev/cu.usbserial-BG00XYPR' }]), '/dev/cu.usbserial-BG00XYPR')
})

test('finds the same adapter on Linux by its serial number', () => {
  const listed = [
    { path: '/dev/ttyUSB0', serialNumber: 'BG00Q55A' },
    { path: '/dev/ttyUSB1', serialNumber: 'BG00XYPR' },
  ]
  assert.equal(findPort(device, listed), '/dev/ttyUSB1')
  assert.equal(findPort({ path: '/dev/tty.usbserial-CHANGE-ME' }, listed), undefined)
})

// What `udevadm info -e` prints on Linux (a Jetson here) with two FTDI adapters
// plugged in. The second one lacks ID_SERIAL_SHORT, as with some systemd versions:
// its /dev/serial/by-id name still carries the serial number.
const UDEVADM = `P: /devices/platform/3610000.xhci/usb1/1-2/1-2.1/1-2.1:1.0/ttyUSB0/tty/ttyUSB0
N: ttyUSB0
E: DEVLINKS=/dev/serial/by-id/usb-FTDI_FT232R_USB_UART_BG00Q55A-if00-port0 /dev/serial/by-path/platform-3610000.xhci-usb-0:2.1:1.0-port0
E: DEVNAME=/dev/ttyUSB0
E: SUBSYSTEM=tty
E: ID_VENDOR_ID=0403
E: ID_MODEL_ID=6001
E: ID_SERIAL_SHORT=BG00Q55A

P: /devices/platform/3610000.xhci/usb1/1-2/1-2.2/1-2.2:1.0/ttyUSB1/tty/ttyUSB1
N: ttyUSB1
E: DEVLINKS=/dev/serial/by-path/platform-3610000.xhci-usb-0:2.2:1.0-port0 /dev/serial/by-id/usb-FTDI_FT232R_USB_UART_BG00XYPR-if00-port0
E: DEVNAME=/dev/ttyUSB1
E: SUBSYSTEM=tty

P: /devices/platform/serial8250/tty/ttyS0
N: ttyS0
E: DEVNAME=/dev/ttyS0

`

test('finds the adapters in what Linux lists (serialport + udevadm)', async () => {
  const { createRequire } = await import('node:module')
  const { PassThrough } = await import('node:stream')
  const { EventEmitter } = await import('node:events')
  const require = createRequire(import.meta.url)
  const { linuxList } = require('@serialport/bindings-cpp/dist/linux-list.js')
  const fakeSpawn = () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    setImmediate(() => {
      child.stdout.end(UDEVADM)
      child.emit('close', 0)
    })
    return child
  }
  const listed = await linuxList(fakeSpawn)
  assert.equal(findPort({ path: '/dev/tty.usbserial-BG00Q55A' }, listed), '/dev/ttyUSB0')
  assert.equal(findPort({ path: '/dev/tty.usbserial-BG00XYPR' }, listed), '/dev/ttyUSB1')
  assert.equal(findPort({ path: '/dev/tty.usbserial-B00008XX' }, listed), undefined)
})
