using System.Text;

namespace PhotoGrader.Core;

/// <summary>图片容器类型。评分与提示词的装载位置随容器不同，但载荷格式一致。</summary>
public enum ImageContainer
{
    Unknown,
    Png,
    Jpeg,
    Webp,
}

/// <summary>容器识别与扩展名白名单。</summary>
public static class ImageContainers
{
    /// <summary>本软件支持的扩展名。扫描图库时按此过滤。</summary>
    public static readonly string[] SupportedExtensions = [".png", ".jpg", ".jpeg", ".webp"];

    internal static readonly byte[] PngSignature =
        [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    public static bool IsSupportedPath(string path) => IsSupportedPath(path.AsSpan());

    /// <summary>按文件名（可含路径）判断扩展名是否在支持列表内。</summary>
    public static bool IsSupportedPath(ReadOnlySpan<char> fileName)
    {
        ReadOnlySpan<char> extension = Path.GetExtension(fileName);
        foreach (string candidate in SupportedExtensions)
        {
            if (extension.Equals(candidate, StringComparison.OrdinalIgnoreCase)) return true;
        }

        return false;
    }

    /// <summary>按扩展名判断容器（图库扫描已按扩展名过滤，用这个分发可省掉一次打开文件）。</summary>
    public static ImageContainer FromPath(string path) =>
        Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".png" => ImageContainer.Png,
            ".jpg" or ".jpeg" => ImageContainer.Jpeg,
            ".webp" => ImageContainer.Webp,
            _ => ImageContainer.Unknown,
        };

    /// <summary>按文件头识别容器，只认可靠的魔数，不靠扩展名猜。</summary>
    public static ImageContainer FromHeader(ReadOnlySpan<byte> header)
    {
        if (header.Length >= 8 && header[..8].SequenceEqual(PngSignature)) return ImageContainer.Png;
        if (header.Length >= 3 && header[0] == 0xFF && header[1] == 0xD8 && header[2] == 0xFF) return ImageContainer.Jpeg;
        if (header.Length >= 12
            && header[..4].SequenceEqual("RIFF"u8)
            && header.Slice(8, 4).SequenceEqual("WEBP"u8))
        {
            return ImageContainer.Webp;
        }

        return ImageContainer.Unknown;
    }

    public static string Describe(ImageContainer container) => container switch
    {
        ImageContainer.Png => "PNG",
        ImageContainer.Jpeg => "JPEG",
        ImageContainer.Webp => "WebP",
        _ => "未知格式",
    };
}
