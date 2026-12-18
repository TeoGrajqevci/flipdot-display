function setup() {
  noStroke()
}

function draw() {
  background(0)
  fill(255)

  textAlign(CENTER, CENTER)
  textStyle(BOLD)
  textSize(width * 0.15)
  text('HELLO', width / 2, height * 0.28)

  let x = width * (0.5 + 0.3 * sin(millis() / 1000))
  circle(x, height * 0.63, height * 0.28)

  rect(width * 0.12, height * 0.85, width * 0.76, height * 0.045)
}
