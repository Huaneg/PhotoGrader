using System.Text.Json;
using System.Text.Json.Serialization;

namespace PhotoGrader.Core;

/// <summary>
/// 评分 JSON 的编解码。三种容器（PNG / JPEG / WebP）共用同一份 JSON，
/// 只是装载位置与本块头部不同：
/// PNG 装进 iTXt 的文本区（496 字节），JPEG 装进 APP15 段、WebP 装进 RIFF 块（均为 512 字节）。
///
/// 字段名刻意取短，以节省定长空间；pl 是紧邻其前的提示词块字节数。
/// </summary>
internal static class GradeJsonCodec
{
    /// <summary>评分 JSON 允许的最大字节数（JPEG / WebP 固定载荷即 512）。</summary>
    public const int MaxJsonBytes = 512;

    private static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static byte[] Serialize(GradeRecord record, int promptLength)
    {
        ArgumentNullException.ThrowIfNull(record);

        return JsonSerializer.SerializeToUtf8Bytes(
            PayloadDto.From(record.Normalized(), Math.Max(0, promptLength)), Options);
    }

    public static bool TryDeserialize(
        ReadOnlySpan<byte> json,
        out GradeRecord? record,
        out string? reason,
        out int promptLength)
    {
        record = null;
        reason = null;
        promptLength = 0;

        // 定长载荷尾部用空格填充，解析前先裁掉
        int end = json.Length;
        while (end > 0 && (json[end - 1] == (byte)' ' || json[end - 1] == 0x00))
        {
            end--;
        }

        if (end == 0)
        {
            reason = "载荷文本为空";
            return false;
        }

        try
        {
            PayloadDto? dto = JsonSerializer.Deserialize<PayloadDto>(json[..end], Options);
            if (dto is null)
            {
                reason = "载荷反序列化结果为空";
                return false;
            }

            record = dto.ToRecord();
            promptLength = Math.Max(0, dto.PromptLength);
            return true;
        }
        catch (JsonException ex)
        {
            reason = "载荷 JSON 解析失败：" + ex.Message;
            return false;
        }
    }

    private sealed class PayloadDto
    {
        [JsonPropertyName("v")] public int Version { get; set; } = GradeRecord.CurrentVersion;

        [JsonPropertyName("r")] public int Rating { get; set; }

        [JsonPropertyName("f")] public int Flag { get; set; }

        [JsonPropertyName("l")] public int Label { get; set; }

        [JsonPropertyName("t")] public long Timestamp { get; set; }

        [JsonPropertyName("p")] public string? OriginPath { get; set; }

        /// <summary>紧邻本块之前的私有提示词块字节数。0 表示没有。</summary>
        [JsonPropertyName("pl")] public int PromptLength { get; set; }

        public static PayloadDto From(GradeRecord r, int promptLength) => new()
        {
            Version = r.Version,
            Rating = r.Rating,
            Flag = (int)r.Flag,
            Label = (int)r.Label,
            Timestamp = r.Timestamp,
            OriginPath = r.OriginPath,
            PromptLength = promptLength,
        };

        public GradeRecord ToRecord() => new()
        {
            Version = Version,
            Rating = Rating,
            Flag = (GradeFlag)Flag,
            Label = (GradeLabel)Label,
            Timestamp = Timestamp,
            OriginPath = OriginPath,
        };
    }
}
