using Jellyfin.Data.Enums;
using Jellyfin.Database.Implementations.Enums;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.TV;
using MediaBrowser.Controller.Library;

namespace Jellyfin.Plugin.PremiumUI.Library;

/// <summary>
/// Keeps the expensive library lookups in memory so that every browser asking
/// for the bootstrap does not trigger a new scan of the database.
/// </summary>
public sealed class LibraryCache
{
    private const int MaxPlayedPerUser = 1000;
    private static readonly TimeSpan _studiosTtl = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan _topTtl = TimeSpan.FromMinutes(30);

    private readonly ILibraryManager _libraryManager;
    private readonly IUserManager _userManager;
    private readonly IUserDataManager _userDataManager;
    private readonly object _studiosSync = new();
    private readonly object _topSync = new();
    private StudioSnapshot? _studios;
    private DateTime _studiosExpireUtc;
    private Guid[]? _top;
    private DateTime _topExpireUtc;

    /// <summary>
    /// Initializes a new instance of the <see cref="LibraryCache"/> class.
    /// </summary>
    /// <param name="libraryManager">Library manager.</param>
    /// <param name="userManager">User manager.</param>
    /// <param name="userDataManager">User data manager.</param>
    public LibraryCache(
        ILibraryManager libraryManager,
        IUserManager userManager,
        IUserDataManager userDataManager)
    {
        _libraryManager = libraryManager;
        _userManager = userManager;
        _userDataManager = userDataManager;
    }

    /// <summary>
    /// Gets every studio of the server.
    /// </summary>
    /// <param name="refresh">Ignores the cached copy; used by the admin panel.</param>
    /// <returns>The studios, sorted by name.</returns>
    internal StudioSnapshot GetStudios(bool refresh = false)
    {
        lock (_studiosSync)
        {
            if (!refresh && _studios is not null && DateTime.UtcNow < _studiosExpireUtc)
            {
                return _studios;
            }

            var items = _libraryManager
                .GetItemList(new InternalItemsQuery
                {
                    IncludeItemTypes = [BaseItemKind.Studio],
                    Recursive = true,
                    Limit = 10000
                })
                .Where(item => !string.IsNullOrWhiteSpace(item.Name))
                .OrderBy(item => item.Name, StringComparer.CurrentCultureIgnoreCase)
                .ThenBy(item => item.Name, StringComparer.Ordinal)
                .ToArray();

            _studios = new StudioSnapshot(
                items,
                items.Select(item => new StudioEntry(item.Id.ToString("N"), item.Name)).ToArray());
            _studiosExpireUtc = DateTime.UtcNow + _studiosTtl;
            return _studios;
        }
    }

    /// <summary>
    /// Gets the most watched movies and series, best first.
    /// </summary>
    /// <returns>Item identifiers. They may include titles a given user cannot
    /// see, so callers must resolve them through the user's own item query.</returns>
    public IReadOnlyList<Guid> GetTop()
    {
        lock (_topSync)
        {
            if (_top is not null && DateTime.UtcNow < _topExpireUtc)
            {
                return _top;
            }

            var plays = new List<TitlePlay>();

            foreach (var user in _userManager.GetUsers().ToArray())
            {
                var items = _libraryManager.GetItemList(new InternalItemsQuery(user)
                {
                    IncludeItemTypes = [BaseItemKind.Movie, BaseItemKind.Episode],
                    IsPlayed = true,
                    Recursive = true,
                    OrderBy = [(ItemSortBy.DatePlayed, SortOrder.Descending)],
                    Limit = MaxPlayedPerUser
                });
                var data = _userDataManager.GetUserDataBatch(items, user);

                foreach (var item in items)
                {
                    var title = item is Episode episode ? episode.SeriesId : item.Id;
                    var count = data.TryGetValue(item.Id, out var userData) ? userData.PlayCount : 1;
                    plays.Add(new TitlePlay(title, user.Id, count));
                }
            }

            _top = TopRanking.Rank(plays, 30);
            _topExpireUtc = DateTime.UtcNow + _topTtl;
            return _top;
        }
    }

    internal sealed record StudioSnapshot(BaseItem[] Items, StudioEntry[] Entries);
}
