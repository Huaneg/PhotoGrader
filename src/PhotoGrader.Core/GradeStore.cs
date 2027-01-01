namespace PhotoGrader.Core;

/// <summary>
/// 评分读写入口。所有评分数据都写入图片文件自身，不使用数据库或 sidecar 文件。
///
/// 支持 PNG / JPEG / WebP 三种容器：载荷格式一致，只是装载位置不同——
/// PNG 用尾部私有 iTXt 块，JPEG 用 SOS 之前的 APP15 段，WebP 用 RIFF 私有块。
/// 读取开销与图片大小无关：PNG 只取文件末尾，JPEG / WebP 只扫段头或块头。
/// </summary>
public static class GradeStore
{
    /// <summary>读取指定图片的评分。</summary>
    public static GradeReadResult Read(string filePath)
    {
        ArgumentException.ThrowIfNullOrEmpty(filePath);

        return ImageContainers.FromPath(filePath) switch
        {
            ImageContainer.Png => PngMetadataStore.ReadGrade(filePath),
            ImageContainer.Jpeg => JpegMetadataStore.ReadGrade(filePath),
            ImageContainer.Webp => WebpMetadataStore.ReadGrade(filePath),
            _ => new GradeReadResult(
                GradeStatus.Unsupported, null, 0, ImageDimension.Unknown,
                "不支持的图片格式（仅支持 PNG / JPEG / WebP）"),
        };
    }

    /// <summary>
    /// 写入评分。写入完成后会回读校验，确认落盘数据可解析且与期望一致。
    /// 已有的提示词块会被原样保留。
    /// </summary>
    public static GradeWriteResult Write(string filePath, GradeRecord record)
    {
        ArgumentException.ThrowIfNullOrEmpty(filePath);
        ArgumentNullException.ThrowIfNull(record);

        ImageContainer container = ImageContainers.FromPath(filePath);

        return container switch
        {
            ImageContainer.Png => PngMetadataStore.WriteGrade(filePath, record),
            ImageContainer.Jpeg => JpegMetadataStore.WriteGrade(filePath, record),
            ImageContainer.Webp => WebpMetadataStore.WriteGrade(filePath, record),
            _ => throw new GradeStoreException(
                $"不支持的图片格式（仅支持 PNG / JPEG / WebP）：{filePath}"),
        };
    }

    /// <summary>只读取评分维度，读不到或出错时返回 null。</summary>
    public static GradeRecord? TryRead(string filePath)
    {
        try
        {
            GradeReadResult result = Read(filePath);
            return result.HasGrade ? result.Record : null;
        }
        catch (IOException)
        {
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
    }
}
