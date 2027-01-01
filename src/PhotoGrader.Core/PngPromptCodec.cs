using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace PhotoGrader.Core;

/// <summary>
/// 提示词载荷与 PNG 私有块的编解码。
///
/// PNG 块布局与规范一致（只是使用私有类型），标准看图软件会把它当作未知的
/// 「附属块」直接跳过，图片照常打开：
/// <code>
///   [ 0 ..  4)   data 长度（大端）
///   [ 4 ..  8)   块类型 "pGpX"
///   [ 8 .. 8+n)  UTF-8 JSON 载荷
///   [8+n ..12+n) CRC-32（覆盖块类型 + 载荷）
/// </code>
///
/// 与评分块的关键差别：长度可变（实测提示词最长 7,850 字），
/// 所以长度记录在评分块的 JSON 里（字段 pl），读取时仍是两次定位。
/// JPEG / WebP 复用同一份 JSON 载荷，只是装载位置不同。
/// </summary>
public static class PngPromptCodec
{
    /// <summary>
    /// 私有块类型。首字母小写表示「附属块」（ancillary）——规范要求解码器忽略
    /// 不认识的附属块；若写成大写会被当成关键块，标准看图软件可能直接报错。
    /// </summary>
    public const string ChunkTypeName = "pGpX";

    /// <summary>块头字节数：长度 4 + 类型 4。</summary>
    public const int HeaderSize = 8;

    /// <summary>块尾 CRC 字节数。</summary>
    public const int CrcSize = 4;

    /// <summary>载荷上限。用于拦截损坏的长度字段造成的巨额分配。</summary>
    public const int MaxPayloadSize = 1024 * 1024;

    private static readonly byte[] ChunkType = Encoding.ASCII.GetBytes(ChunkTypeName);

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>把提示词记录序列化成 UTF-8 JSON 载荷（不含任何块头）。</summary>
    public static byte[] SerializePayload(PromptRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);

        byte[] json = JsonSerializer.SerializeToUtf8Bytes(record, JsonOptions);
        if (json.Length > MaxPayloadSize)
        {
            throw new PromptStoreException(
                $"提示词载荷过大：{json.Length} 字节，上限 {MaxPayloadSize} 字节。");
        }

        return json;
    }

    /// <summary>解析 UTF-8 JSON 载荷（不含块头与 CRC）。</summary>
    public static bool TryDeserializePayload(
        ReadOnlySpan<byte> json,
        out PromptRecord? record,
        out string? reason)
    {
        record = null;
        reason = null;

        try
        {
            PromptRecord? parsed = JsonSerializer.Deserialize<PromptRecord>(json, JsonOptions);
            if (parsed is null)
            {
                reason = "提示词载荷反序列化结果为空";
                return false;
            }

            if (parsed.IsEmpty)
            {
                reason = "提示词载荷内容为空";
                return false;
            }

            record = parsed;
            return true;
        }
        catch (JsonException ex)
        {
            reason = "提示词载荷 JSON 解析失败：" + ex.Message;
            return false;
        }
    }

    /// <summary>构造完整的 PNG 提示词块（长度 + 类型 + 载荷 + CRC）。</summary>
    public static byte[] Build(PromptRecord record)
    {
        byte[] json = SerializePayload(record);

        byte[] block = new byte[HeaderSize + json.Length + CrcSize];
        BinaryPrimitives.WriteUInt32BigEndian(block.AsSpan(0, 4), (uint)json.Length);
        ChunkType.CopyTo(block, 4);
        json.CopyTo(block, HeaderSize);
        BinaryPrimitives.WriteUInt32BigEndian(
            block.AsSpan(HeaderSize + json.Length, 4),
            Crc32.Compute(ChunkType, json));

        return block;
    }

    /// <summary>解析 PNG 提示词块。失败时给出可读原因。</summary>
    public static bool TryParse(ReadOnlySpan<byte> block, out PromptRecord? record, out string? reason)
    {
        record = null;
        reason = null;

        if (block.Length < HeaderSize + CrcSize)
        {
            reason = "提示词块长度不足";
            return false;
        }

        uint declared = BinaryPrimitives.ReadUInt32BigEndian(block[..4]);
        if (declared > MaxPayloadSize)
        {
            reason = $"提示词长度字段异常：{declared}";
            return false;
        }

        if (declared != (uint)(block.Length - HeaderSize - CrcSize))
        {
            reason = $"提示词长度字段为 {declared}，实际载荷 {block.Length - HeaderSize - CrcSize}";
            return false;
        }

        if (!block.Slice(4, 4).SequenceEqual(ChunkType))
        {
            reason = "未找到私有提示词块 pGpX";
            return false;
        }

        ReadOnlySpan<byte> payload = block.Slice(HeaderSize, (int)declared);
        uint storedCrc = BinaryPrimitives.ReadUInt32BigEndian(block.Slice(HeaderSize + (int)declared, 4));
        if (storedCrc != Crc32.Compute(ChunkType, payload))
        {
            reason = "提示词块 CRC 校验失败";
            return false;
        }

        return TryDeserializePayload(payload, out record, out reason);
    }

    /// <summary>块头是否具备本软件提示词块的外形（长度与类型匹配）。</summary>
    public static bool LooksLikeOurBlock(ReadOnlySpan<byte> header)
    {
        if (header.Length < HeaderSize) return false;

        uint declared = BinaryPrimitives.ReadUInt32BigEndian(header[..4]);
        return declared > 0
            && declared <= MaxPayloadSize
            && header.Slice(4, 4).SequenceEqual(ChunkType);
    }
}
