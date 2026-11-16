// 与照片墙相邻照片的视觉间距一致，行高计算须先扣除这些间隙。
const PHOTO_GAP_RPX = 6;

/**
 * 按常见相册行列组合分组，并按原始宽高比计算铺满一行的权重。
 * @param {number} count 该篇动态的照片数，仅支持一至九张。
 * @param {number[]} ratios 原始宽度除以高度，未加载或非法尺寸使用方形占位。
 * @returns {object[]} 保持原顺序的行、照片索引、比例总和及需扣除的间隙。
 */
function photoRows(count, ratios = []) {
  // 防止异常元数据制造无界布局；图片内容不参与计算，也不修改原图。
  if (!Number.isInteger(count) || count < 1 || count > 9) return [];
  const rows = [];
  for (let start = 0; start < count;) {
    const remaining = count - start;
    // 四张排两行两列；七张以3+2+2收尾，避免最后孤立一张突然变大。
    const size = remaining === 4 ? 2 : Math.min(3, remaining);
    const pictures = Array.from({ length: size }, (_, offset) => {
      const index = start + offset,
        ratio = ratios[index];
      // 等真实尺寸回调再调整，不能用无效数值算出零高或无限高的容器。
      return { index, ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 1 };
    });
    rows.push({
      id: start,
      pictures,
      // 共用行高=(可用宽度-间隙)/比例总和，各图按权重分宽即可保持原比例。
      ratio: pictures.reduce((sum, picture) => sum + picture.ratio, 0),
      gap: (size - 1) * PHOTO_GAP_RPX,
      gapSize: PHOTO_GAP_RPX,
    });
    start += size;
  }
  return rows;
}

module.exports = { photoRows };
