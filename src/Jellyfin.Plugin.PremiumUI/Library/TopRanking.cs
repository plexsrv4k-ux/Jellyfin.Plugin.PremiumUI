namespace Jellyfin.Plugin.PremiumUI.Library;

/// <summary>
/// Plays of one title (a movie, or the series an episode belongs to) by one user.
/// </summary>
internal readonly record struct TitlePlay(Guid Title, Guid User, int Count);

/// <summary>
/// Orders titles by popularity.
/// </summary>
internal static class TopRanking
{
    /// <summary>
    /// Ranks by number of different viewers first, so that one person watching a
    /// long series does not outrank something everybody has seen. Total plays
    /// break ties.
    /// </summary>
    public static Guid[] Rank(IEnumerable<TitlePlay> plays, int limit)
        => plays
            .Where(play => play.Title != Guid.Empty)
            .GroupBy(play => play.Title)
            .Select(group => (
                Title: group.Key,
                Viewers: group.Select(play => play.User).Distinct().Count(),
                Plays: group.Sum(play => (long)Math.Max(play.Count, 1))))
            .OrderByDescending(entry => entry.Viewers)
            .ThenByDescending(entry => entry.Plays)
            .ThenBy(entry => entry.Title)
            .Take(limit)
            .Select(entry => entry.Title)
            .ToArray();
}
