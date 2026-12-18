function setup() {
  noStroke()
  textAlign(CENTER, CENTER)
  frameRate(30)
  noiseSeed(8)
  noiseDetail(3, 0.5)
}

function draw() {
  background(0)
  fill(255)

  let now = new Date()
  let hours = now.getHours()
  let minutes = now.getMinutes()
  let seconds = now.getSeconds() + now.getMilliseconds() / 1000
  let clockTime = hours * 3600 + minutes * 60 + seconds
  let showClock = seconds % 30 < 6

  // Texture, mathematics, and a minimal moving shape: fifteen seconds each.
  let section = floor(clockTime / 15)
  let phase = clockTime % 15
  let animation = section % 3
  let direction = hours % 2 === 0 ? 1 : -1

  // Flow continuously, then briefly move in half-second beats and pauses.
  let motion = clockTime
  if (phase >= 9 && phase < 13) {
    let beat = floor((phase - 9) * 2)
    let pulse = constrain(((phase - 9) * 2 - beat) / 0.24, 0, 1)
    pulse = pulse * pulse * (3 - 2 * pulse)
    motion = section * 15 + 9 + (beat + pulse) / 2
  }

  let columns = round(width / height * 42)
  let transition = constrain(phase / 1.6, 0, 1)

  // The snake changes pace every 0.5–1.5 seconds in a five-second phrase.
  let snakeCycle = floor(clockTime / 5)
  let rhythm = clockTime % 5
  // Add up the distance travelled so speed changes never jump to a new position.
  let travel
  let snakePulse = 0
  if (rhythm < 1) {
    travel = rhythm * 0.9
  } else if (rhythm < 2) {
    let burst = rhythm - 1
    // A one-second surge, easing from the glide to full speed and back.
    travel = 0.9 + burst * 0.9 + 2 * (burst - sin(TWO_PI * burst) / TWO_PI)
  } else if (rhythm < 2.5) {
    travel = 3.8 + (rhythm - 2) * 0.9
  } else if (rhythm < 4) {
    // Alternate three strong pulses with six quicker, smaller pulses.
    let divisions = snakeCycle % 2 === 0 ? 2 : 4
    let beat = floor((rhythm - 2.5) * divisions)
    let beatPhase = (rhythm - 2.5) * divisions - beat
    let step = constrain(beatPhase / 0.36, 0, 1)
    step = step * step * (3 - 2 * step)
    travel = 4.25 + (beat + step) * 1.4 / divisions
    // A small swell accompanies each forward pulse, followed by a quiet hold.
    snakePulse = sin(PI * constrain(beatPhase / 0.48, 0, 1)) ** 2
  } else {
    travel = 6.35 + (rhythm - 4) * 0.9
  }
  let snakeMotion = snakeCycle * 7.25 + travel

  let snake = new Array(columns * 42).fill(false)
  let snakeSegments = 180
  for (let segment = 0; segment < snakeSegments; segment++) {
    let past = (snakeMotion - segment * 0.045) * direction
    let x = columns / 2 + sin(past * 0.29) * columns * 0.31
      + sin(past * 0.63 + 1) * columns * 0.1
    let y = 21 + sin(past * 0.43 + 2) * 9 + sin(past * 0.71) * 3
    let taper = 1 - segment / (snakeSegments - 1)
    let radius = 0.85 + taper * (1.5 + snakePulse * 0.6)
    for (let row = max(0, floor(y - radius)); row < min(42, ceil(y + radius)); row++) {
      for (let column = max(0, floor(x - radius)); column < min(columns, ceil(x + radius)); column++) {
        let dx = column + 0.5 - x
        let dy = row + 0.5 - y
        if (dx * dx + dy * dy < radius * radius) snake[row * columns + column] = true
      }
    }
  }

  // Rotate the mathematical field slowly, without adding noise to its geometry.
  let angle = motion * 0.075 * direction
  let turnX = cos(angle)
  let turnY = sin(angle)
  push()
  scale(width / columns, height / 42)

  for (let row = 0; row < 42; row++) {
    for (let column = 0; column < columns; column++) {
      let x = column + motion * 1.2 * direction
      let y = row + sin(motion * 0.08) * 5

      let grain = noise(x * 0.68, y * 0.68, 10)
      let density = noise(column * 0.05 - motion * 0.08, row * 0.08, 99)
      let textureOn = grain > 0.42 + (density - 0.44) * 0.85

      let centeredX = column + 0.5 - columns / 2
      let centeredY = row + 0.5 - 21
      let u = centeredX * turnX - centeredY * turnY
      let v = centeredX * turnY + centeredY * turnX
      let a = cos(u * 0.34 + motion * 0.35)
      let b = cos((u * 0.5 + v * 0.866) * 0.34 - motion * 0.28)
      let c = cos((u * 0.5 - v * 0.866) * 0.34 + motion * 0.21)
      let mathOn = abs(a + b + c) < 0.3

      let changed = noise(column * 0.17, row * 0.17, 12) < transition
      let scene = changed ? animation : (animation + 2) % 3
      let lit = scene === 0 ? textureOn : scene === 1 ? mathOn : snake[row * columns + column]
      if (lit) rect(column, row, 1, 1)
    }
  }

  // The time is the only text. Its outline follows the digits, not a rectangle.
  if (showClock) {
    textFont('Courier New')
    textStyle(BOLD)
    textSize(22)
    stroke(0)
    strokeWeight(2)
    strokeJoin(ROUND)
    text(nf(hours, 2) + ':' + nf(minutes, 2), columns / 2, 21)
  }

  pop()
}
