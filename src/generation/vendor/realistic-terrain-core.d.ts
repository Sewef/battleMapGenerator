declare const realisticTerrain: {
  prova: {
    canyon(seed: number, width: number, height: number, cellSize: number): Float32Array;
  };
  scorda(): void;
  fiumi(
    heights: Float32Array,
    width: number,
    height: number,
    cellSize: number,
    minimumArea: number,
  ): { area: Float32Array };
};

export default realisticTerrain;
