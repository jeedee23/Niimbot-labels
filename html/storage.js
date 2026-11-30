export const storageTypes = [
  { value: 'mini125', label: 'Mini drawer 125', flag: 'is_mini125' },
  { value: 'long250', label: 'Long drawer 250', flag: 'is_long_drawer_250' },
  { value: 'video_box', label: 'Video box', flag: 'is_video_box' },
  { value: 'closet_drawer', label: 'Closet drawer', flag: 'is_closet_drawer' },
  { value: 'closed_plank', label: 'Closed plank', flag: 'is_closed_plank' }
];

export function storageFlags(storageType) {
  if (!storageTypes.some(type => type.value === storageType)) throw new Error('Unknown storage type.');
  return Object.fromEntries(storageTypes.map(type => [type.flag, type.value === storageType]));
}
