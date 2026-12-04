export function createDrawerFilter(query) {
  const range = /^\s*(\d{1,3})\s*-\s*(\d{1,3})\s*$/.exec(query);
  if (range) {
    const start = Number(range[1]);
    const end = Number(range[2]);
    return drawer => Number(drawer.number) >= start && Number(drawer.number) <= end;
  }
  const words = Array.from(query.toLocaleLowerCase().matchAll(/"([^"]*)"?|([^\s"]+)/g),
    match => match[1] ?? match[2]).filter(Boolean);
  return drawer => {
    const fields = [drawer.number, drawer.position, drawer.title, drawer.description, drawer.remark, drawer.link,
      ...drawer.searchTag].map(value => value.toLocaleLowerCase());
    return words.every(word => fields.some(value => value.includes(word)));
  };
}
