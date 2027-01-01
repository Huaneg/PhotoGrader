using System.Diagnostics;
using System.IO.Compression;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PhotoGrader.Core;

/// <summary>一条导入失败/跳过的记录。</summary>
public sealed record ImportFailure(string Entry, string Reason);

/// <summary>导入进度回调。</summary>
/// <param name="Stage">阶段名，用于界面显示。</param>
/// <param name="PartIndex">当前卷序号（从 1 开始）。</param>
/// <param name="PartCount">总卷数。</param>
/// <param name="Scanned">已扫描的图片条目数。</param>
/// <param name="Imported">已导入的图片数。</param>
/// <param name="TotalImages">预测的图片条目总数（清单读完后可得）。</param>
/// <param name="TotalOutputs">任务引用的输出图片总数。</param>
public sealed record ImportProgress(
    string Stage,
    int PartIndex,
    int PartCount,
    int Scanned,
    int Imported,
    int TotalImages,
    int TotalOutputs);

/// <summary>一次备份包导入的结果。</summary>
public sealed class ImportReport
{
    public string BackupName { get; init; } = string.Empty;

    public string DestinationDirectory { get; init; } = string.Empty;

    /// <summary>备份里读到的任务数（全部卷合计）。</summary>
    public int TaskCount { get; init; }

    /// <summary>任务引用的输出图片标识数。</summary>
    public int OutputHashCount { get; init; }

    /// <summary>五个包里扫到的图片条目总数。</summary>
    public int ImageEntriesScanned { get; init; }

    /// <summary>成功导入（已写入提示词）的图片数。</summary>
    public int Imported { get; init; }

    /// <summary>包内未与任何任务输出对应的图片（参考图等），已跳过。</summary>
    public int SkippedReferenceImages { get; init; }

    /// <summary>目标目录里已存在同任务导入的文件，已跳过。</summary>
    public int SkippedAlreadyImported { get; init; }

    public int Failed { get; init; }

    /// <summary>任务里引用了、但包里没找到对应文件的输出数。</summary>
    public int MissingOutputFiles { get; init; }

    public long ElapsedMs { get; init; }

    /// <summary>找不到文件的输出标识，便于排查。</summary>
    public List<string> MissingHashes { get; init; } = [];

    public List<ImportFailure> Failures { get; init; } = [];

    public string ToJson() => JsonSerializer.Serialize(this, new JsonSerializerOptions
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    });
}

/// <summary>
/// gpt-image-playground 多卷备份包的导入器。
///
/// 对应关系说明：manifest 里 tasks 的 outputImages 与 imageFiles 的键是同一个
/// 64 位十六进制标识，但它**不是**包内文件内容的 SHA-256（导出过程中图片字节已变，
/// 实测 10 个样本全部对不上）。因此正确的对应链是：
/// <code>
///   tasks[].outputImages → imageFiles[该标识].path → 包内条目名
/// </code>
/// 按条目名匹配既准确又不必为了认图多读一遍 1 GB 数据。
///
/// 导入流程：
/// 1. 逐卷读 manifest.json（任务记录集中在第 1 卷，图片按卷分布）；
/// 2. 汇总「输出标识 → 包内路径」与「路径 → 提示词」；
/// 3. 逐卷顺序扫描 images/*，命中路径的图片写入私有提示词载荷后落盘；
/// 4. 输出 import-report.json。全程不重编码、不二次压缩。
/// </summary>
public static class BackupImporter
{
    public static ImportReport Import(
        IReadOnlyList<string> archivePaths,
        string destinationDirectory,
        IProgress<ImportProgress>? progress = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(archivePaths);
        ArgumentException.ThrowIfNullOrEmpty(destinationDirectory);
        if (archivePaths.Count == 0) throw new ArgumentException("没有提供备份包。");

        Stopwatch stopwatch = Stopwatch.StartNew();
        Directory.CreateDirectory(destinationDirectory);

        List<string> partPaths = archivePaths.OrderBy(p => p, StringComparer.OrdinalIgnoreCase).ToList();
        string backupName = string.Empty;
        int taskCount = 0;
        int totalImages = 0;

        var recordsByHash = new Dictionary<string, PromptRecord>(StringComparer.OrdinalIgnoreCase);
        var pathByHash = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var failures = new List<ImportFailure>();

        // ---------- 第一遍：读全部卷的 manifest ----------
        for (int i = 0; i < partPaths.Count; i++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            string path = partPaths[i];
            if (!File.Exists(path))
            {
                throw new ArgumentException($"备份包不存在：{path}");
            }

            if (backupName.Length == 0) backupName = DetectBackupName(path);

            try
            {
                using var zip = ZipFile.OpenRead(path);
                totalImages += CountImageEntries(zip);
                progress?.Report(new ImportProgress("读取清单", i + 1, partPaths.Count, 0, 0, totalImages, recordsByHash.Count));
                ZipArchiveEntry? manifestEntry = zip.Entries.FirstOrDefault(
                    e => string.Equals(e.Name, "manifest.json", StringComparison.OrdinalIgnoreCase));

                if (manifestEntry is null)
                {
                    failures.Add(new ImportFailure(Path.GetFileName(path), "包内没有 manifest.json"));
                    continue;
                }

                using var stream = manifestEntry.Open();
                using var document = JsonDocument.Parse(stream);
                JsonElement root = document.RootElement;

                // imageFiles：标识 → 包内相对路径。每卷只列本卷持有的文件，需要全体合并。
                if (root.TryGetProperty("imageFiles", out JsonElement imageFiles)
                    && imageFiles.ValueKind == JsonValueKind.Object)
                {
                    foreach (JsonProperty property in imageFiles.EnumerateObject())
                    {
                        if (property.Value.ValueKind != JsonValueKind.Object) continue;
                        if (!property.Value.TryGetProperty("path", out JsonElement pathElement)) continue;

                        string? relativePath = pathElement.GetString();
                        if (relativePath is { Length: > 0 })
                        {
                            pathByHash[property.Name] = NormalizeEntryName(relativePath);
                        }
                    }
                }

                if (!root.TryGetProperty("tasks", out JsonElement tasksElement)
                    || tasksElement.ValueKind != JsonValueKind.Array)
                {
                    continue;
                }

                long importedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

                foreach (JsonElement task in tasksElement.EnumerateArray())
                {
                    taskCount++;

                    if (!task.TryGetProperty("outputImages", out JsonElement outputElement)
                        || outputElement.ValueKind != JsonValueKind.Array)
                    {
                        continue;
                    }

                    string prompt = task.TryGetProperty("prompt", out JsonElement promptElement)
                        ? promptElement.GetString() ?? string.Empty
                        : string.Empty;

                    if (string.IsNullOrWhiteSpace(prompt)) continue;

                    PromptRecord record = BuildRecord(task, prompt, backupName, importedAt);

                    foreach (JsonElement hashElement in outputElement.EnumerateArray())
                    {
                        string? hash = hashElement.GetString();
                        if (hash is { Length: 64 }) recordsByHash[hash] = record;
                    }
                }
            }
            catch (Exception ex) when (ex is IOException or InvalidDataException or JsonException)
            {
                failures.Add(new ImportFailure(Path.GetFileName(path), "读取清单失败：" + ex.Message));
            }
        }

        // 解析「包内路径 → 提示词」
        var byPath = new Dictionary<string, (string Hash, PromptRecord Record)>(StringComparer.OrdinalIgnoreCase);
        foreach ((string hash, PromptRecord record) in recordsByHash)
        {
            if (!pathByHash.TryGetValue(hash, out string? relativePath)) continue;
            if (byPath.ContainsKey(relativePath)) continue;

            byPath[relativePath] = (hash, record);
        }

        // ---------- 第二遍：逐卷扫描图片并落盘 ----------
        int scanned = 0;
        int imported = 0;
        int skippedReference = 0;
        int skippedExisting = 0;
        int failed = 0;
        var presentHashes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        for (int i = 0; i < partPaths.Count; i++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            string path = partPaths[i];

            try
            {
                using var zip = ZipFile.OpenRead(path);

                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    cancellationToken.ThrowIfCancellationRequested();

                    if (entry.FullName.EndsWith('/')
                        || !entry.FullName.StartsWith("images/", StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    scanned++;
                    if (scanned % 20 == 0)
                    {
                        progress?.Report(new ImportProgress("导入图片", i + 1, partPaths.Count, scanned, imported, totalImages, recordsByHash.Count));
                    }

                    string key = NormalizeEntryName(entry.FullName);
                    if (!byPath.TryGetValue(key, out (string Hash, PromptRecord Record) hit))
                    {
                        // 参考图、输入素材等不导
                        skippedReference++;
                        continue;
                    }

                    // 只要包内确实有这张输出图，就不算「缺失」——已导入过的、复制失败的都算包内存在
                    presentHashes.Add(hit.Hash);

                    // 临时文件必须保留原扩展名：容器分发按扩展名走
                    string tempPath = Path.Combine(
                        destinationDirectory,
                        $".import-{Guid.NewGuid():N}{Path.GetExtension(entry.Name)}");

                    try
                    {
                        CopyEntry(entry, tempPath);

                        PromptRecord record = CloneForFile(hit.Record, entry.FullName);
                        PromptStore.Write(tempPath, record);

                        (string finalPath, bool alreadyImported) = ReserveDestination(
                            destinationDirectory, entry.Name, record.TaskId);

                        if (alreadyImported)
                        {
                            DeleteQuietly(tempPath);
                            skippedExisting++;
                            continue;
                        }

                        if (record.CreatedAt > 0)
                        {
                            DateTimeOffset created = DateTimeOffset.FromUnixTimeMilliseconds(record.CreatedAt);
                            File.SetCreationTimeUtc(tempPath, created.UtcDateTime);
                            File.SetLastWriteTimeUtc(tempPath, created.UtcDateTime);
                        }

                        File.Move(tempPath, finalPath, overwrite: false);
                        imported++;
                    }
                    catch (Exception ex) when (ex is IOException or InvalidDataException
                                                   or UnauthorizedAccessException or PromptStoreException)
                    {
                        failed++;
                        failures.Add(new ImportFailure(entry.FullName, ex.Message));
                        DeleteQuietly(tempPath);
                    }
                }
            }
            catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
            {
                failures.Add(new ImportFailure(Path.GetFileName(path), "读取压缩包失败：" + ex.Message));
            }
        }

        List<string> missing = recordsByHash.Keys
            .Where(h => !presentHashes.Contains(h))
            .ToList();

        stopwatch.Stop();

        var report = new ImportReport
        {
            BackupName = backupName,
            DestinationDirectory = destinationDirectory,
            TaskCount = taskCount,
            OutputHashCount = recordsByHash.Count,
            ImageEntriesScanned = scanned,
            Imported = imported,
            SkippedReferenceImages = skippedReference,
            SkippedAlreadyImported = skippedExisting,
            Failed = failed,
            MissingOutputFiles = missing.Count,
            MissingHashes = missing,
            ElapsedMs = (long)stopwatch.ElapsedMilliseconds,
            Failures = failures,
        };

        try
        {
            File.WriteAllText(
                Path.Combine(destinationDirectory, "import-report.json"),
                report.ToJson(),
                new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // 报告写不进去不影响图片本身
        }

        progress?.Report(new ImportProgress("完成", partPaths.Count, partPaths.Count, scanned, imported, totalImages, recordsByHash.Count));
        return report;
    }

    // ---------- 清单解析 ----------

    private static string NormalizeEntryName(string entryName) =>
        entryName.Replace('\\', '/').TrimStart('.', '/');

    /// <summary>数一卷里 images/ 下的图片条目，用于给界面一个确定的分母。</summary>
    private static int CountImageEntries(ZipArchive zip) =>
        zip.Entries.Count(e =>
            !e.FullName.EndsWith('/')
            && e.FullName.StartsWith("images/", StringComparison.OrdinalIgnoreCase));

    private static PromptRecord BuildRecord(
        JsonElement task, string prompt, string backupName, long importedAt)
    {
        JsonElement? parameters = null;
        if (task.TryGetProperty("params", out JsonElement paramsElement)
            && paramsElement.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
        {
            parameters = JsonSerializer.Deserialize<JsonElement>(paramsElement.GetRawText());
        }

        string[]? inputs = null;
        if (task.TryGetProperty("inputImageIds", out JsonElement inputsElement)
            && inputsElement.ValueKind == JsonValueKind.Array)
        {
            inputs = inputsElement.EnumerateArray()
                .Select(e => e.GetString())
                .Where(s => s is not null)
                .Select(s => s!)
                .ToArray();
        }

        return new PromptRecord
        {
            Prompt = prompt,
            Model = ReadString(task, "apiModel"),
            Provider = ReadString(task, "apiProvider"),
            TaskId = ReadString(task, "id"),
            BackupName = backupName,
            CreatedAt = ReadLong(task, "createdAt"),
            FinishedAt = ReadLong(task, "finishedAt"),
            Elapsed = ReadLong(task, "elapsed"),
            Source = "generated",
            Params = parameters,
            InputHashes = inputs,
            ImportedAt = importedAt,
        };
    }

    private static PromptRecord CloneForFile(PromptRecord template, string originPath) => new()
    {
        Version = template.Version,
        Prompt = template.Prompt,
        Model = template.Model,
        Provider = template.Provider,
        TaskId = template.TaskId,
        BackupName = template.BackupName,
        CreatedAt = template.CreatedAt,
        FinishedAt = template.FinishedAt,
        Elapsed = template.Elapsed,
        Source = template.Source,
        Params = template.Params,
        InputHashes = template.InputHashes,
        ImportedAt = template.ImportedAt,
        OriginPath = originPath,
    };

    private static string? ReadString(JsonElement element, string name) =>
        element.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static long ReadLong(JsonElement element, string name) =>
        element.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.Number
            ? value.GetInt64()
            : 0;

    private static string DetectBackupName(string archivePath)
    {
        string name = Path.GetFileNameWithoutExtension(archivePath);
        name = Regex.Replace(name, @"_part\d+$", string.Empty, RegexOptions.IgnoreCase);
        name = Regex.Replace(name, @"_\d+parts$", string.Empty, RegexOptions.IgnoreCase);
        if (name.StartsWith("gpt-image-playground-", StringComparison.OrdinalIgnoreCase))
        {
            name = name["gpt-image-playground-".Length..];
        }

        return name;
    }

    // ---------- 文件操作 ----------

    private static void CopyEntry(ZipArchiveEntry entry, string tempPath)
    {
        using var source = entry.Open();
        using var target = new FileStream(tempPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);

        byte[] buffer = new byte[81920];
        int read;
        while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
        {
            target.Write(buffer, 0, read);
        }

        target.Flush(flushToDisk: true);
    }

    /// <summary>
    /// 决定落盘文件名。已有同名文件且确实是同一张图（同任务）时判定为已导入；
    /// 同名不同内容则追加「 (2)」「 (3)」。
    /// </summary>
    private static (string Path, bool SameContentExists) ReserveDestination(
        string directory, string fileName, string? taskId)
    {
        string safeName = string.IsNullOrWhiteSpace(fileName) ? "image.png" : fileName;
        string stem = Path.GetFileNameWithoutExtension(safeName);
        string extension = Path.GetExtension(safeName);

        string candidate = Path.Combine(directory, safeName);
        if (!File.Exists(candidate))
        {
            return (candidate, false);
        }

        if (IsSameImage(candidate, taskId)) return (candidate, true);

        for (int index = 2; index < 1000; index++)
        {
            candidate = Path.Combine(directory, $"{stem} ({index}){extension}");
            if (!File.Exists(candidate)) return (candidate, false);
            if (IsSameImage(candidate, taskId)) return (candidate, true);
        }

        return (Path.Combine(directory, $"{stem} ({Guid.NewGuid():N}){extension}"), false);
    }

    /// <summary>已有文件里写入的是同一任务号的提示词，说明之前就导入过。</summary>
    private static bool IsSameImage(string path, string? taskId)
    {
        if (taskId is null) return false;

        try
        {
            PromptReadResult prompt = PromptStore.Read(path);
            return prompt.HasPrompt
                && string.Equals(prompt.Record!.TaskId, taskId, StringComparison.Ordinal);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static void DeleteQuietly(string path)
    {
        try
        {
            if (File.Exists(path)) File.Delete(path);
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }
}
