// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import type { AppShellState, SanitizedFriendEntry } from '../../src/shared/types';
import { installNxrpcBridge, makeAppShellState } from './helpers/nxrpcBridge';

function makeFriendPickerShellState(overrides: Partial<AppShellState> = {}): AppShellState {
  return makeAppShellState('idle', {
    friends: {
      status: 'loaded',
      items: [],
      lastFetchedAtMs: 1_700_000_000_000,
      errorMessage: null,
    },
    ...overrides,
  });
}

describe('Friend Picker & Target Profile UI via window.nxrpc seam', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders guided empty-friend-list state with Refresh trigger and populates profiles on refresh', async () => {
    const user = userEvent.setup();
    const populatedFriends: SanitizedFriendEntry[] = [
      {
        nsaId: 'nsa-alex',
        name: 'Alex Switch',
        imageUri: 'https://cdn.example.com/alex.png',
        presence: {
          state: 'PLAYING',
          updatedAt: 1700000000,
          logoutAt: 0,
          platform: 'Switch 2',
          game: {
            name: 'Mario Kart World',
            imageUri: null,
            shopUri: null,
            sysDescription: 'Online Knockout Tour',
          },
        },
      },
    ];

    const { api } = installNxrpcBridge(makeFriendPickerShellState(), {
      refreshFriendList: (curr) => ({
        ...curr,
        friends: {
          status: 'loaded',
          items: populatedFriends,
          lastFetchedAtMs: 1_700_000_010_000,
          errorMessage: null,
        },
      }),
    });

    const { container } = render(<App view="full" />);

    expect(await screen.findByTestId('empty-friend-list')).toBeInTheDocument();
    expect(screen.getByText(/No friends found/i)).toBeInTheDocument();
    expect(screen.getByText(/linked to a Nintendo Switch profile/i)).toBeInTheDocument();

    const refreshButtons = screen.getAllByRole('button', { name: /Refresh/i });
    expect(refreshButtons.length).toBeGreaterThanOrEqual(1);
    await user.click(refreshButtons[0]!);

    expect(api.refreshFriendList).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Alex Switch')).toBeInTheDocument();
    expect(screen.getByText(/Playing Mario Kart World/i)).toBeInTheDocument();
    expect(screen.queryByTestId('empty-friend-list')).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('lists populated profiles (nickname, avatar, sanitized Presence Snapshot), selects active Target Profile, and resets Play Session on switch', async () => {
    const baseNow = Date.now();
    const user = userEvent.setup();

    const friends: SanitizedFriendEntry[] = [
      {
        nsaId: 'nsa-alex',
        name: 'Alex Switch',
        imageUri: 'https://cdn.example.com/alex.png',
        presence: {
          state: 'PLAYING',
          updatedAt: 1700000000,
          logoutAt: 0,
          platform: 'Switch 2',
          game: {
            name: 'Mario Kart World',
            imageUri: 'https://img-eshop.cdn.nintendo.net/i/mkw.jpg',
            shopUri: 'https://ec.nintendo.com/title_detail/mkw',
            sysDescription: 'Online Knockout Tour',
          },
        },
      },
      {
        nsaId: 'nsa-sam',
        name: 'Sam Handheld',
        imageUri: null,
        presence: {
          state: 'PLAYING',
          updatedAt: 1700000300,
          logoutAt: 0,
          platform: 'Switch',
          game: {
            name: 'Splatoon 3',
            imageUri: null,
            shopUri: 'https://ec.nintendo.com/title_detail/s3',
            sysDescription: 'Anarchy Battle',
          },
        },
      },
      {
        nsaId: 'nsa-kai',
        name: 'Kai Offline',
        imageUri: null,
        presence: {
          state: 'OFFLINE',
          updatedAt: 0,
          logoutAt: 1699990000,
          platform: null,
          game: null,
        },
      },
    ];

    const startedAtAlex = baseNow - 300_000; // 05:00 elapsed

    const { api } = installNxrpcBridge(
      makeFriendPickerShellState({
        friends: {
          status: 'loaded',
          items: friends,
          lastFetchedAtMs: baseNow,
          errorMessage: null,
        },
      }),
      {
        selectTargetProfile: (curr, nsaId) => {
          const picked = friends.find((entry) => entry.nsaId === nsaId) ?? null;
          if (!picked) return curr;
          if (picked.nsaId === 'nsa-alex' || picked.nsaId === 'nsa-sam') {
            const startedAtEpochMs = picked.nsaId === 'nsa-alex' ? startedAtAlex : Date.now();
            return {
              ...curr,
              target: {
                selectedNsaId: picked.nsaId,
                profile: picked,
                snapshot: null,
                notFoundOnFriendList: false,
              },
              preview: {
                mode: 'live',
                targetName: picked.name,
                platform: picked.presence.platform,
                gameName: picked.presence.game!.name,
                sysDescription: picked.presence.game!.sysDescription,
                imageUri: picked.presence.game!.imageUri,
                startedAtEpochMs,
                graceRemainingSec: null,
                syncedSecondsAgo: 0,
                outgoingDiscordPayload: { details: picked.presence.game!.name },
              },
            };
          }
          return {
            ...curr,
            target: {
              selectedNsaId: picked.nsaId,
              profile: picked,
              snapshot: null,
              notFoundOnFriendList: false,
            },
            preview: {
              mode: 'idle',
              targetName: picked.name,
              platform: picked.presence.platform,
              gameName: null,
              sysDescription: null,
              imageUri: null,
              startedAtEpochMs: null,
              graceRemainingSec: null,
              syncedSecondsAgo: 0,
              outgoingDiscordPayload: null,
            },
          };
        },
      },
    );

    const { container } = render(<App view="full" />);
    await act(async () => {});

    expect(screen.getByRole('img', { name: 'Alex Switch' })).toHaveAttribute(
      'src',
      'https://cdn.example.com/alex.png',
    );
    expect(screen.getByText('Playing Mario Kart World · Switch 2')).toBeInTheDocument();
    expect(screen.getByText('Playing Splatoon 3 · Switch')).toBeInTheDocument();
    expect(screen.getByText('Offline')).toBeInTheDocument();

    // Select Alex Switch -> 05:00 elapsed & active badge
    await user.click(screen.getByRole('button', { name: /Alex Switch/i }));
    expect(api.selectTargetProfile).toHaveBeenCalledWith('nsa-alex');
    expect(screen.getByTestId('active-target-badge')).toHaveTextContent('Active: Alex Switch');
    expect(screen.getByText('05:00 elapsed')).toBeInTheDocument();

    // Switch to Sam Handheld -> Play Session resets immediately to 00:00 elapsed
    await user.click(screen.getByRole('button', { name: /Sam Handheld/i }));
    expect(api.selectTargetProfile).toHaveBeenCalledWith('nsa-sam');
    expect(screen.getByTestId('active-target-badge')).toHaveTextContent('Active: Sam Handheld');
    expect(screen.getByText('00:00 elapsed')).toBeInTheDocument();
    expect(screen.queryByText('05:00 elapsed')).not.toBeInTheDocument();

    // Switch to Kai Offline -> Play Session ends, Idle state
    await user.click(screen.getByRole('button', { name: /Kai Offline/i }));
    expect(api.selectTargetProfile).toHaveBeenCalledWith('nsa-kai');
    expect(screen.getByTestId('active-target-badge')).toHaveTextContent('Active: Kai Offline');
    expect(screen.queryByText(/elapsed/)).not.toBeInTheDocument();
    expect(screen.getByText('Not in a game')).toBeInTheDocument();

    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');
  });

  it('surfaces active Target Profile and missing/unselected Target Profile prompts in Variant B Popover', async () => {
    const user = userEvent.setup();
    const targetEntry: SanitizedFriendEntry = {
      nsaId: 'nsa-alex',
      name: 'Alex Switch',
      imageUri: 'https://cdn.example.com/alex.png',
      presence: {
        state: 'PLAYING',
        updatedAt: 1700000000,
        logoutAt: 0,
        platform: 'Switch 2',
        game: {
          name: 'Mario Kart World',
          imageUri: null,
          shopUri: null,
          sysDescription: 'Online Knockout Tour',
        },
      },
    };

    // 1. Authenticated with no Target Profile selected -> prompts user & opens Full Window
    const { api, publish } = installNxrpcBridge(
      makeFriendPickerShellState({
        popoverVisible: true,
        fullWindowVisible: false,
      }),
    );

    const { container } = render(<App view="popover" />);
    const promptBtn = await screen.findByRole('button', { name: /Select Target Profile/i });
    await user.click(promptBtn);
    expect(api.openFullWindow).toHaveBeenCalledTimes(1);

    // 2. Active Target Profile bound -> surfaced cleanly in Variant B Popover
    await act(async () => {
      publish(
        makeFriendPickerShellState({
          popoverVisible: true,
          fullWindowVisible: false,
          target: {
            selectedNsaId: targetEntry.nsaId,
            profile: targetEntry,
            snapshot: null,
            notFoundOnFriendList: false,
          },
          preview: {
            mode: 'live',
            targetName: targetEntry.name,
            platform: 'Switch 2',
            gameName: 'Mario Kart World',
            sysDescription: 'Online Knockout Tour',
            imageUri: null,
            startedAtEpochMs: Date.now() - 65_000,
            graceRemainingSec: null,
            syncedSecondsAgo: 2,
            outgoingDiscordPayload: { details: 'Mario Kart World' },
          },
        }),
      );
    });

    const targetStrip = screen.getByTestId('popover-target-profile');
    expect(targetStrip).toHaveTextContent('Alex Switch');
    expect(targetStrip).toHaveTextContent(/Playing/i);
    expect(screen.getByRole('img', { name: 'Alex Switch' })).toHaveAttribute(
      'src',
      'https://cdn.example.com/alex.png',
    );
    expect(container.textContent).not.toContain('totalPlayTime');
    expect(container.textContent).not.toContain('firstPlayedAt');

    // 3. Missing Target Profile alert surfaces cleanly in Variant B Popover
    await act(async () => {
      publish(
        makeFriendPickerShellState({
          popoverVisible: true,
          fullWindowVisible: false,
          target: {
            selectedNsaId: 'nsa-missing',
            profile: null,
            snapshot: null,
            notFoundOnFriendList: true,
          },
        }),
      );
    });
    expect(screen.getByRole('button', { name: /Target Profile not found/i })).toBeInTheDocument();
  });

  it('displays active single-player games when Coral presence state is ONLINE with a game object, while keeping ONLINE without a game as Online', async () => {
    installNxrpcBridge(
      makeFriendPickerShellState({
        friends: {
          status: 'loaded',
          items: [
            {
              nsaId: 'nsa-mmx',
              name: 'SinglePlayerUser',
              imageUri: null,
              presence: {
                state: 'ONLINE',
                updatedAt: 1700000000,
                logoutAt: 0,
                platform: 'Switch',
                game: {
                  name: 'Mega Man X Legacy Collection',
                  imageUri: null,
                  shopUri: null,
                  sysDescription: null,
                },
              },
            },
            {
              nsaId: 'nsa-home',
              name: 'HomeMenuUser',
              imageUri: null,
              presence: {
                state: 'ONLINE',
                updatedAt: 1700000000,
                logoutAt: 0,
                platform: 'Switch 2',
                game: null,
              },
            },
          ],
          lastFetchedAtMs: Date.now(),
          errorMessage: null,
        },
      }),
    );

    render(<App view="full" />);
    expect(await screen.findByText('Playing Mega Man X Legacy Collection · Switch')).toBeInTheDocument();
    expect(screen.getByText('Online · Switch 2')).toBeInTheDocument();
  });
});
