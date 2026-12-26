export const memorialCameras = [
  { id: "main", name: "Огонь и стела" },
  { id: "square", name: "Площадь" },
  { id: "side", name: "Боковой обзор" },
] as const

export type MemorialCamera = typeof memorialCameras[number]
