using System.Text.Json;
using System.Text.Json.Serialization;

namespace PhotoGrader.Core;

/// <summary>
/// 一张图片的生成提示词记录。与 <see cref="GradeRecord"/> 一样，它被写进图片文件本身，
/// 不依赖任何外部数据库；区别是它是本软件私有的可变长载荷，只有本软件能解析。
///
/// 数据来源是 gpt-image-playground 的备份包：备份里的 tasks[] 带 prompt / 模型 / 参数，
/// 通过 outputImages 的 sha256 与图片一一对应。
/// </summary>
public sealed class PromptRecord
{
    /// <summary>当前载荷格式版本。</summary>
    public const int CurrentVersion = 1;

    [JsonPropertyName("v")]
    public int Version { get; set; } = CurrentVersion;

    /// <summary>提示词原文，可能很长（实测最多 7,850 字）。</summary>
    [JsonPropertyName("prompt")]
    public string Prompt { get; set; } = string.Empty;

    /// <summary>生成模型，例如 gpt-image-2。</summary>
    [JsonPropertyName("model")]
    public string? Model { get; set; }

    /// <summary>接口提供方，例如 openai。</summary>
    [JsonPropertyName("provider")]
    public string? Provider { get; set; }

    /// <summary>备份里的原始任务 ID（task-&lt;id&gt;.png 中的 id）。</summary>
    [JsonPropertyName("task")]
    public string? TaskId { get; set; }

    /// <summary>来源备份标识，例如 backup_2026-11-17_00-55-25。</summary>
    [JsonPropertyName("backup")]
    public string? BackupName { get; set; }

    /// <summary>生成时间（Unix 毫秒）。注意与评分里的 Unix 秒不同。</summary>
    [JsonPropertyName("created")]
    public long CreatedAt { get; set; }

    /// <summary>完成时间（Unix 毫秒）。</summary>
    [JsonPropertyName("finished")]
    public long FinishedAt { get; set; }

    /// <summary>生成耗时（毫秒）。</summary>
    [JsonPropertyName("elapsed")]
    public long Elapsed { get; set; }

    /// <summary>原始来源类型：generated / upload。</summary>
    [JsonPropertyName("source")]
    public string? Source { get; set; }

    /// <summary>生成参数原文（size / quality / n / frame_count 等），原样保留。</summary>
    [JsonPropertyName("params")]
    public JsonElement? Params { get; set; }

    /// <summary>参考输入图的 sha256 列表，用于回溯用了哪张参考图。</summary>
    [JsonPropertyName("inputs")]
    public string[]? InputHashes { get; set; }

    /// <summary>本软件写入该提示词的时间（Unix 毫秒）。</summary>
    [JsonPropertyName("imported")]
    public long ImportedAt { get; set; }

    /// <summary>备份包内的原始相对路径，例如 images/task-xxx.png。</summary>
    [JsonPropertyName("path")]
    public string? OriginPath { get; set; }

    /// <summary>提示词是否为空。</summary>
    [JsonIgnore]
    public bool IsEmpty => string.IsNullOrWhiteSpace(Prompt);
}

/// <summary>读取提示词的结果状态。</summary>
public enum PromptStatus
{
    /// <summary>成功读到提示词。</summary>
    Ok,

    /// <summary>图片本身有效，但没有写入过提示词。</summary>
    NoPrompt,

    /// <summary>存在提示词块但校验失败（截断或内容损坏）。</summary>
    Corrupted,

    /// <summary>不是 PNG，或文件过小。</summary>
    Unsupported,
}

/// <summary>读取提示词的结果。</summary>
public readonly record struct PromptReadResult(
    PromptStatus Status,
    PromptRecord? Record,
    GradeRecord? Grade,
    long PromptBytes,
    string? Detail)
{
    public bool HasPrompt => Status == PromptStatus.Ok && Record is not null;
}

/// <summary>写入提示词的结果。</summary>
public readonly record struct PromptWriteResult(
    long PromptBytes,
    long FileLength,
    TimeSpan Elapsed);

/// <summary>提示词读写出错。</summary>
public sealed class PromptStoreException : Exception
{
    public PromptStoreException(string message) : base(message) { }

    public PromptStoreException(string message, Exception inner) : base(message, inner) { }
}
