// Reloj inyectable: todo el código que decide si una reserva venció usa este reloj,
// nunca Date.now() directamente. Así la demostración y las pruebas "adelantan" 16 minutos
// sin esperar 16 minutos.
export class Reloj {
  #desfaseMs = 0;
  ahora() {
    return new Date(Date.now() + this.#desfaseMs);
  }
  avanzar(minutos) {
    this.#desfaseMs += minutos * 60_000;
    return this.ahora();
  }
  reiniciar() {
    this.#desfaseMs = 0;
  }
}

// Reloj controlado a mano, para pruebas deterministas.
export class RelojFijo extends Reloj {
  #base = new Date('2026-01-01T12:00:00Z').getTime();
  #desfase = 0;
  ahora() {
    return new Date(this.#base + this.#desfase);
  }
  avanzar(minutos) {
    this.#desfase += minutos * 60_000;
    return this.ahora();
  }
  reiniciar() {
    this.#desfase = 0;
  }
}
