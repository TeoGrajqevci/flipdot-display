// Decides which side a dot shows from its RGBA pixel. The simulation and the
// real display both use this, so they always agree. `threshold` (0–255) is the
// brightness where a dot turns white; the slider on the page sets it.
export const DEFAULT_THRESHOLD = 128
export const HYSTERESIS = 16

export function dotTarget(source, offset, current, threshold = DEFAULT_THRESHOLD) {
  const brightness = (source[offset] * 0.299 + source[offset + 1] * 0.587
    + source[offset + 2] * 0.114) * source[offset + 3] / 255
  // Hysteresis prevents antialiased shape edges from chattering.
  return brightness > threshold + (current ? -HYSTERESIS : HYSTERESIS) ? 1 : 0
}

// Each disk has its own angle, angular velocity, and small actuator delay.
// This simulation uses canvas pixels only and has no dependency on p5.js.
export class FlipDotState {
  constructor(count) {
    this.angles = new Float32Array(count)
    this.velocities = new Float32Array(count)
    this.targets = new Uint8Array(count)
    this.activeTargets = new Uint8Array(count)
    this.readyAt = new Float64Array(count)
    this.impactArmed = new Uint8Array(count)
    this.events = []
    this.pixels = new Uint8Array(count * 4)
  }

  update(source, elapsed, now) {
    this.events.length = 0
    // Small integration steps keep actuator motion stable at different frame rates.
    const duration = Math.max(0, Math.min(elapsed, 0.05))
    const steps = Math.max(1, Math.ceil(duration / (1 / 240)))
    const dt = duration / steps

    for (let i = 0; i < this.angles.length; i++) {
      const offset = i * 4
      const target = dotTarget(source, offset, this.targets[i])
      const variation = ((i * 137 + 53) % 251) / 251
      if (target !== this.targets[i]) {
        this.targets[i] = target
        this.readyAt[i] = now + 0.012 + variation * 0.045
      }

      if (now >= this.readyAt[i] && this.activeTargets[i] !== this.targets[i]) {
        this.activeTargets[i] = this.targets[i]
        this.impactArmed[i] = 1
        this.events.push({ index: i, kind: 0, strength: 0.3, delay: 0 })
      }
      const destination = this.activeTargets[i] * Math.PI
      const torque = 580 + variation * 100
      for (let step = 0; step < steps; step++) {
        // Limited actuator torque accelerates the disk; air/bearing drag brakes it.
        const drive = Math.max(-torque, Math.min(torque,
          1400 * (destination - this.angles[i])))
        this.velocities[i] += (drive - 18 * this.velocities[i]) * dt
        this.angles[i] += this.velocities[i] * dt

        // Contact with a mechanical stop produces a short, damped rebound.
        if (this.angles[i] < 0 || this.angles[i] > Math.PI) {
          const speed = Math.abs(this.velocities[i])
          const atDestination = this.activeTargets[i] ? this.angles[i] > Math.PI : this.angles[i] < 0
          if (this.impactArmed[i] && atDestination && speed > 0.5) {
            this.events.push({ index: i, kind: 1,
              strength: Math.min(1, Math.max(0.35, speed / 14)), delay: step * dt })
            this.impactArmed[i] = 0
          }
          this.angles[i] = Math.max(0, Math.min(Math.PI, this.angles[i]))
          this.velocities[i] *= -(0.12 + variation * 0.06)
        }
      }
      if (Math.abs(destination - this.angles[i]) < 0.001
        && Math.abs(this.velocities[i]) < 0.025) {
        this.angles[i] = destination
        this.velocities[i] = 0
      }

      // Pack an angle into two bytes with padding around the physical travel range.
      const angle = Math.max(0, Math.min(1, (this.angles[i] + 0.5) / (Math.PI + 1)))
      const packed = Math.round(angle * 65535)
      this.pixels[offset] = packed >> 8
      this.pixels[offset + 1] = packed & 255
      this.pixels[offset + 3] = 255
    }
    return this.pixels
  }
}
