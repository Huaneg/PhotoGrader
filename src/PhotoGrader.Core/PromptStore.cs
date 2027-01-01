namespace PhotoGrader.Core;

/// <summary>
/// 提示词读写入口。提示词是本软件私有的可变长载荷，写入图片文件自身。
///
/// 三种容器各自装载
/// PNG：可变长私有块 pGpX，位置紧贴评分块之前，长度记在评分 JSON 的 pl 字段；
/// JPEG：SOS 之前的 APP15 段，标签 PGPR；
/// WebP：RIFF 私有块，FourCC 为 PGPR。
/// 都不改变像素数据，不做任何重编码或二次压缩。
/// </summary>
public static class PromptStore
{
    /// <summary>读取指定图片的提示词。</summary>
    public static PromptReadResult Read(string filePath)
    {
        ArgumentException.ThrowIfNullOrEmpty(filePath);

        return ImageContainers.FromPath(filePath) switch
        {
            ImageContainer.Png => PngMetadataStore.ReadPrompt(filePath),
            ImageContainer.Jpeg => JpegMetadataStore.ReadPrompt(filePath),
            ImageContainer.Webp => WebpMetadataStore.ReadPrompt(filePath),
            _ => new PromptReadResult(
                PromptStatus.Unsupported, null, null, 0,
                "不支持的图片格式（仅支持 PNG / JPEG / WebP）"),
        };
    }

    /// <summary>写入提示词。写入完成后会回读校验。</summary>
    public static PromptWriteResult Write(string filePath, PromptRecord record)
    {
        ArgumentException.ThrowIfNullOrEmpty(filePath);
        ArgumentNullException.ThrowIfNull(record);

        ImageContainer container = ImageContainers.FromPath(filePath);

        return container switch
        {
            ImageContainer.Png => PngMetadataStore.WritePrompt(filePath, record),
            ImageContainer.Jpeg => JpegMetadataStore.WritePrompt(filePath, record),
            ImageContainer.Webp => WebpMetadataStore.WritePrompt(filePath, record),
            _ => throw new PromptStoreException(
                $"不支持的图片格式（仅支持 PNG / JPEG / WebP）：{filePath}"),
        };
    }

    /// <summary>只取提示词文本，读不到或出错时返回 null。</summary>
    public static string? TryReadPrompt(string filePath)
    {
        try
        {
            PromptReadResult result = Read(filePath);
            return result.HasPrompt ? result.Record!.Prompt : null;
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
