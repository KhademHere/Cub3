declare module 'troika-three-text' {
  export * from 'troika-types/packages/troika-three-text/dist/src/index';
}

declare module 'cubejs' {
  export default class Cube {
    constructor(other?: Cube);
    static initSolver(): void;
    static fromString(facelets: string): Cube;
    static random(): Cube;
    static inverse(alg: string): string;
    move(alg: string): this;
    solve(maxDepth?: number): string;
    isSolved(): boolean;
    asString(): string;
    clone(): Cube;
    identity(): this;
  }
}

