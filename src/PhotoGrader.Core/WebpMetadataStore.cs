using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;

namespace PhotoGrader.Core;

/// <summary>
/// WebP（RIFF 容器）的评分 / 提示词读写。
///
/// 与 JPEG 同思路：不重编码，只在容器末尾追加两个私有 RIFF 块，
/// 并修正 RIFF 总长度字段。解码器会忽略未知块，图片照常打开。
/// </summary>
internal static class WebpMetadataStore
{
    private const string GradeTag = "PGGR";
    private const string PromptTag = "PGPR";
    private const int PayloadSize = 512;
    private const int CrcSize = 4;
    private const int TagSize = 4;
    private const int GradePayloadLength = PayloadSize + CrcSize;

    private sealed class Scan
    {
        public bool Ok;
        public string? Reason;
        public int Width;
        public int Height;
        public long RiffEnd;
        public byte[]? GradePayload;
        public long GradeStart;
        public long GradeEnd;
        public byte[]? PromptPayload;
        public long PromptStart;
        public long PromptEnd;
    }

    // ---------- 读取 ----------

    public static GradeReadResult ReadGrade(string filePath)
    {
        using var stream = new FileStream(
            filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        Scan scan = ScanFile(stream);
        if (!scan.Ok)
        {
            return new GradeReadResult(
                GradeStatus.Unsupported, null, stream.Length, ImageDimension.Unknown, scan.Reason);
        }

        ImageDimension dimension = new(scan.Width, scan.Height);

        if (scan.GradePayload is null)
        {
            return new GradeReadResult(GradeStatus.NoGrade, null, stream.Length, dimension, null)
            {
                PromptLength = scan.PromptPayload?.Length ?? 0,
            };
        }

        if (!TryParseGradePayload(scan.GradePayload, out GradeRecord? record, out string? reason, out int promptLength))
        {
            return new GradeReadResult(GradeStatus.Corrupted, null, stream.Length, dimension, reason);
        }

        return new GradeReadResult(GradeStatus.Ok, record, stream.Length, dimension, null)
        {
            PromptLength = promptLength,
        };
    }

    public static PromptReadResult ReadPrompt(string filePath)
    {
        using var stream = new FileStream(
            filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        Scan scan = ScanFile(stream);
        if (!scan.Ok)
        {
            return new PromptReadResult(PromptStatus.Unsupported, null, null, 0, scan.Reason);
        }

        GradeRecord? grade = null;
        if (scan.GradePayload is not null
            && TryParseGradePayload(scan.GradePayload, out GradeRecord? parsed, out _, out _))
        {
            grade = parsed;
        }

        if (scan.PromptPayload is null)
        {
            return new PromptReadResult(PromptStatus.NoPrompt, null, grade, 0, null);
        }

        if (!TryParsePromptPayload(scan.PromptPayload, out PromptRecord? record, out string? reason))
        {
            return new PromptReadResult(
                PromptStatus.Corrupted, null, grade, scan.PromptPayload.Length, reason);
        }

        return new PromptReadResult(PromptStatus.Ok, record, grade, scan.PromptPayload.Length, null);
    }

    // ---------- 写入 ----------

    public static GradeWriteResult WriteGrade(string filePath, GradeRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);

        Stopwatch stopwatch = Stopwatch.StartNew();
        bool created = false;
        Scan scan;
        byte[]? newGradeChunk = null;
        byte[]? newPromptChunk = null;

        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            scan = ScanFile(stream);
            if (!scan.Ok)
            {
                throw new GradeStoreException($"不是可识别的 WebP（{scan.Reason}）：{filePath}");
            }

            int promptLength = scan.PromptPayload?.Length ?? 0;
            byte[] payload = BuildGradePayload(record, promptLength);

            if (scan.GradePayload is not null)
            {
                stream.Seek(scan.GradeStart + 8, SeekOrigin.Begin);
                stream.Write(payload);
                stream.Flush(flushToDisk: true);
            }
            else
            {
                newGradeChunk = BuildChunk(GradeTag, payload);
                if (scan.PromptPayload is not null)
                {
                    newPromptChunk = BuildChunk(PromptTag, scan.PromptPayload);
                }

                created = true;
            }
        }

        // 重写必须在原句柄关闭之后进行
        if (newGradeChunk is not null)
        {
            RewriteWithChunks(filePath, scan, newGradeChunk, newPromptChunk);
        }

        stopwatch.Stop();

        GradeReadResult check = ReadGrade(filePath);
        if (!check.HasGrade || !check.Record!.SameGradeAs(record))
        {
            throw new GradeStoreException(
                $"写入后回读校验失败：{filePath}（状态 {check.Status}，{check.Detail ?? "数值不一致"}）");
        }

        return new GradeWriteResult(created, GradePayloadLength, stopwatch.Elapsed);
    }

    public static PromptWriteResult WritePrompt(string filePath, PromptRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);

        Stopwatch stopwatch = Stopwatch.StartNew();
        byte[] promptPayload = BuildPromptPayload(record);
        long fileLength;

        Scan scan;
        byte[]? newGradeChunk = null;
        byte[]? newPromptChunk = null;

        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            scan = ScanFile(stream);
            if (!scan.Ok)
            {
                throw new PromptStoreException($"不是可识别的 WebP（{scan.Reason}）：{filePath}");
            }

            GradeRecord grade = new();
            if (scan.GradePayload is not null
                && TryParseGradePayload(scan.GradePayload, out GradeRecord? parsed, out _, out _))
            {
                grade = parsed!;
            }

            byte[] gradePayload = BuildGradePayload(grade, promptPayload.Length);

            if (scan.PromptPayload is not null
                && scan.GradePayload is not null
                && scan.PromptPayload.Length == promptPayload.Length)
            {
                stream.Seek(scan.PromptStart + 8, SeekOrigin.Begin);
                stream.Write(promptPayload);
                stream.Flush(flushToDisk: true);
            }
            else
            {
                newGradeChunk = BuildChunk(GradeTag, gradePayload);
                newPromptChunk = BuildChunk(PromptTag, promptPayload);
            }
        }

        if (newGradeChunk is not null)
        {
            RewriteWithChunks(filePath, scan, newGradeChunk, newPromptChunk!);
        }

        fileLength = new FileInfo(filePath).Length;

        stopwatch.Stop();

        PromptReadResult check = ReadPrompt(filePath);
        if (!check.HasPrompt || !string.Equals(check.Record!.Prompt, record.Prompt, StringComparison.Ordinal))
        {
            throw new PromptStoreException(
                $"写入后回读校验失败：{filePath}（状态 {check.Status}，{check.Detail ?? "内容不一致"}）");
        }

        return new PromptWriteResult(promptPayload.Length, fileLength, stopwatch.Elapsed);
    }

    // ---------- 扫描 ----------

    private static Scan ScanFile(Stream stream)
    {
        var scan = new Scan();
        long length = stream.Length;
        if (length < 12)
        {
            scan.Reason = "文件长度不足";
            return scan;
        }

        Span<byte> header = stackalloc byte[12];
        stream.Position = 0;
        stream.ReadExactly(header);

        if (!header[..4].SequenceEqual("RIFF"u8) || !header.Slice(8, 4).SequenceEqual("WEBP"u8))
        {
            scan.Reason = "缺少 RIFF/WEBP 头";
            return scan;
        }

        long riffEnd = 8L + BinaryPrimitives.ReadUInt32LittleEndian(header.Slice(4, 4));
        if (riffEnd > length) riffEnd = length;
        scan.RiffEnd = riffEnd;

        long pos = 12;
        byte[] chunkHead = new byte[8];
        byte[] vp8x = new byte[10];
        byte[] vp8 = new byte[10];
        byte[] vp8l = new byte[5];

        while (pos + 8 <= riffEnd)
        {
            stream.Position = pos;
            stream.ReadExactly(chunkHead);

            string fourcc = Encoding.ASCII.GetString(chunkHead, 0, 4);
            uint chunkSize = BinaryPrimitives.ReadUInt32LittleEndian(chunkHead.AsSpan(4, 4));
            int padding = (int)(chunkSize & 1);
            long payloadOffset = pos + 8;

            if (payloadOffset + chunkSize > riffEnd)
            {
                scan.Reason = "块长度超出文件范围";
                return scan;
            }

            if (fourcc == GradeTag || fourcc == PromptTag)
            {
                byte[] payload = ReadBytes(stream, payloadOffset, (int)chunkSize);
                if (fourcc == GradeTag)
                {
                    scan.GradePayload = payload;
                    scan.GradeStart = pos;
                    scan.GradeEnd = payloadOffset + chunkSize + padding;
                }
                else
                {
                    scan.PromptPayload = payload;
                    scan.PromptStart = pos;
                    scan.PromptEnd = payloadOffset + chunkSize + padding;
                }
            }
            else if (fourcc == "VP8X" && chunkSize >= 10)
            {
                stream.Position = payloadOffset;
                stream.ReadExactly(vp8x);
                scan.Width = (int)ReadUInt24LittleEndian(vp8x.AsSpan(4, 3)) + 1;
                scan.Height = (int)ReadUInt24LittleEndian(vp8x.AsSpan(7, 3)) + 1;
            }
            else if (fourcc == "VP8 " && chunkSize >= 10)
            {
                stream.Position = payloadOffset;
                stream.ReadExactly(vp8);
                if (vp8[3] == 0x9D && vp8[4] == 0x01 && vp8[5] == 0x2A)
                {
                    scan.Width = BinaryPrimitives.ReadUInt16LittleEndian(vp8.AsSpan(6, 2)) & 0x3FFF;
                    scan.Height = BinaryPrimitives.ReadUInt16LittleEndian(vp8.AsSpan(8, 2)) & 0x3FFF;
                }
            }
            else if (fourcc == "VP8L" && chunkSize >= 5)
            {
                stream.Position = payloadOffset;
                stream.ReadExactly(vp8l);
                if (vp8l[0] == 0x2F)
                {
                    uint bits = BinaryPrimitives.ReadUInt32LittleEndian(vp8l.AsSpan(1, 4));
                    scan.Width = (int)(bits & 0x3FFF) + 1;
                    scan.Height = (int)((bits >> 14) & 0x3FFF) + 1;
                }
            }

            pos = payloadOffset + chunkSize + padding;
        }

        scan.Ok = true;
        return scan;
    }

    private static uint ReadUInt24LittleEndian(ReadOnlySpan<byte> data) =>
        (uint)(data[0] | (data[1] << 8) | (data[2] << 16));

    private static byte[] ReadBytes(Stream stream, long offset, int count)
    {
        byte[] buffer = new byte[count];
        stream.Position = offset;
        stream.ReadExactly(buffer);
        return buffer;
    }

    // ---------- 载荷 ----------

    private static byte[] BuildGradePayload(GradeRecord record, int promptLength)
    {
        byte[] json = GradeJsonCodec.Serialize(record, promptLength);
        if (json.Length > PayloadSize)
        {
            throw new GradeStoreException(
                $"评分载荷超出容量：{json.Length} 字节，上限 {PayloadSize} 字节。");
        }

        byte[] payload = new byte[GradePayloadLength];
        json.CopyTo(payload, 0);
        for (int i = json.Length; i < PayloadSize; i++) payload[i] = (byte)' ';

        uint crc = Crc32.Compute(Encoding.ASCII.GetBytes(GradeTag), payload.AsSpan(0, PayloadSize));
        BinaryPrimitives.WriteUInt32BigEndian(payload.AsSpan(PayloadSize, 4), crc);
        return payload;
    }

    private static bool TryParseGradePayload(
        byte[] payload,
        out GradeRecord? record,
        out string? reason,
        out int promptLength)
    {
        record = null;
        reason = null;
        promptLength = 0;

        if (payload.Length != GradePayloadLength)
        {
            reason = $"评分块长度异常：{payload.Length}";
            return false;
        }

        uint stored = BinaryPrimitives.ReadUInt32BigEndian(payload.AsSpan(PayloadSize, 4));
        if (stored != Crc32.Compute(Encoding.ASCII.GetBytes(GradeTag), payload.AsSpan(0, PayloadSize)))
        {
            reason = "评分块 CRC 校验失败";
            return false;
        }

        return GradeJsonCodec.TryDeserialize(payload.AsSpan(0, PayloadSize), out record, out reason, out promptLength);
    }

    private static byte[] BuildPromptPayload(PromptRecord record)
    {
        byte[] json = PngPromptCodec.SerializePayload(record);
        byte[] payload = new byte[json.Length + CrcSize];
        json.CopyTo(payload, 0);
        uint crc = Crc32.Compute(Encoding.ASCII.GetBytes(PromptTag), json);
        BinaryPrimitives.WriteUInt32BigEndian(payload.AsSpan(json.Length, 4), crc);
        return payload;
    }

    private static bool TryParsePromptPayload(byte[] payload, out PromptRecord? record, out string? reason)
    {
        record = null;
        reason = null;

        if (payload.Length <= CrcSize)
        {
            reason = "提示词块长度不足";
            return false;
        }

        int jsonLength = payload.Length - CrcSize;
        uint stored = BinaryPrimitives.ReadUInt32BigEndian(payload.AsSpan(jsonLength, 4));
        if (stored != Crc32.Compute(Encoding.ASCII.GetBytes(PromptTag), payload.AsSpan(0, jsonLength)))
        {
            reason = "提示词块 CRC 校验失败";
            return false;
        }

        return PngPromptCodec.TryDeserializePayload(payload.AsSpan(0, jsonLength), out record, out reason);
    }

    private static byte[] BuildChunk(string fourcc, byte[] payload)
    {
        int padding = payload.Length & 1;
        byte[] chunk = new byte[8 + payload.Length + padding];
        Encoding.ASCII.GetBytes(fourcc).CopyTo(chunk, 0);
        BinaryPrimitives.WriteUInt32LittleEndian(chunk.AsSpan(4, 4), (uint)payload.Length);
        payload.CopyTo(chunk, 8);
        return chunk;
    }

    // ---------- 重写 ----------

    private static void RewriteWithChunks(string filePath, Scan scan, byte[] gradeChunk, byte[]? promptChunk)
    {
        DateTime lastWrite = File.GetLastWriteTimeUtc(filePath);
        DateTime creation = File.GetCreationTimeUtc(filePath);

        string temp = filePath + ".pg_tmp";

        try
        {
            using (var source = new FileStream(
                       filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var target = new FileStream(
                       temp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                Span<byte> head = stackalloc byte[12];
                source.ReadExactly(head);
                target.Write(head);

                long copied = 12;
                foreach ((long start, long end) in Ours(scan))
                {
                    if (start < 12 || end <= start) continue;
                    CopyRange(source, target, copied, start - copied);
                    copied = end;
                }

                CopyRange(source, target, copied, scan.RiffEnd - copied);

                target.Write(gradeChunk);
                if (promptChunk is not null) target.Write(promptChunk);
                target.Flush(flushToDisk: true);

                long total = target.Length;
                target.Position = 4;
                byte[] sizeBytes = new byte[4];
                BinaryPrimitives.WriteUInt32LittleEndian(sizeBytes, (uint)(total - 8));
                target.Write(sizeBytes);
                target.Flush(flushToDisk: true);
            }

            File.Move(temp, filePath, overwrite: true);
            File.SetLastWriteTimeUtc(filePath, lastWrite);
            File.SetCreationTimeUtc(filePath, creation);
        }
        catch
        {
            try { if (File.Exists(temp)) File.Delete(temp); } catch { /* 清理失败不影响主流程 */ }
            throw;
        }
    }

    private static IEnumerable<(long Start, long End)> Ours(Scan scan)
    {
        if (scan.GradePayload is not null) yield return (scan.GradeStart, scan.GradeEnd);
        if (scan.PromptPayload is not null) yield return (scan.PromptStart, scan.PromptEnd);
    }

    private static void CopyRange(Stream source, Stream target, long from, long count)
    {
        if (count <= 0) return;

        source.Position = from;
        byte[] buffer = new byte[81920];
        long remaining = count;
        while (remaining > 0)
        {
            int read = source.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
            if (read <= 0) throw new IOException("读取源文件时提前结束");
            target.Write(buffer, 0, read);
            remaining -= read;
        }
    }
}
