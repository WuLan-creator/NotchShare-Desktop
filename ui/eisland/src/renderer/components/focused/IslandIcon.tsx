// Original outline set. 16-unit grid, 1-unit rounded lines at navigation size.
const lines: Record<string,string> = {
  notchShare:'M1.5 7 8 1l6.5 6v7a.6.6 0 0 1-.6.6H9.7V10H6.3v4.6H2.1a.6.6 0 0 1-.6-.6Z',
  aiChat:'M2.8 12.1a7 7 0 1 1 3.3 2.4L1.4 15l1.4-2.9ZM5.4 6.3h5.2m-5.2 3h3',
  todo:'M5 2.5H2.2V15h11.6V2.5H11M5 1h6v3H5ZM4.8 9l2.1 2.1 4.4-4.5',
  serverStatus:'M1.5 2h13v5h-13ZM1.5 9h13v5h-13ZM4 4.5h.1M4 11.5h.1M7 4.5h5M7 11.5h5',
  websiteStatus:'M1 12.8l4.7-5 3.2 3L15 4M10 4h5v5',
  calculator:'M2.5 1h11v14h-11ZM5 4h6M5 8h2m-1-1v2m3-1h2m-6 4h2m2-1h2m-2 2h2',
  worldClock:'M15 8A7 7 0 1 1 1 8a7 7 0 1 1 14 0ZM8 3.5V8l3.4 2',
  toolbox:'M1.5 5h13v9h-13ZM5 5V2h6v3M1.5 8.5h13M7 7.5h2v2H7Z',
  urlFavorites:'M3.5 1.5h9v13L8 11.7l-4.5 2.8Z',
  wallpaperMarket:'M1.5 2.5h13v11h-13ZM2 11.5l4-4 3.2 3.2 2-2 3 3M10.5 5.5h.1',
  settings:'M1 4h8m4 0h2M1 12h2m4 0h8M13 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM7 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  devices:'M7.5 10H1V2h11v3M5.5 10v2.5m-2.5 0h4.5M10 6.5h5V14h-5Zm2 6h1',
  sharing:'M1.2 4.2h13.6v8.6H1.2ZM4 7h.1m2.5 0h.1m2.5 0h.1m2.5 0h.1M5.4 10h5.2',
  files:'M1 6.5 15 1l-5.5 14L7 9Zm6 2.5 8-8',
  remote:'M1.3 2.5h13.4v9H1.3ZM8 11.5V14m-3 0h6M5.3 9l5-4m-3 0h3v3',
  clipboard:'M4 2H2v12h4M4 1h5v2H4Zm3 4h7v10H7Z',
  back:'M10.5 2.8 5.3 8l5.2 5.2',
  server:'M4.2 12.5a3.2 3.2 0 1 1 0-6.4 4 4 0 0 1 7.9.9h.2a2.75 2.75 0 0 1 0 5.5Z',
};
export function IslandIcon({id}:{id:string}) {
  return <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round"><path d={lines[id] || lines.devices}/></svg>;
}
