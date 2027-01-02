/** Local renderings of the four room finishes. No workspace content is cached in these images. */
const rooms = {
  lake: new URL('./lake.webp', import.meta.url).href,
  city: new URL('./city.webp', import.meta.url).href,
  study: new URL('./study.webp', import.meta.url).href,
  pine: new URL('./pine.webp', import.meta.url).href,
}
const interiors = {
  lake: new URL('./lake-room.webp', import.meta.url).href,
  city: new URL('./city-room.webp', import.meta.url).href,
  study: new URL('./study-room.webp', import.meta.url).href,
  pine: new URL('./pine-room.webp', import.meta.url).href,
}

export const shore = new URL('./shore.webp', import.meta.url).href
export function lodgeImage(theme: keyof typeof rooms = 'lake', wide = false) {
  return (wide ? interiors : rooms)[theme]
}
