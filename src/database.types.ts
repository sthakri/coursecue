export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

type CanvasConnection = {
  user_id: string
  canvas_host: string
  canvas_user_id: number | null
  encrypted_token: string
  connection_version: string
  reconnect_required: boolean
  created_at: string
  updated_at: string
  last_synced_at: string | null
}

type CanvasSyncState = {
  user_id: string
  connection_version: string
  issued_run: string
  run_started_at: string | null
  published_run: string
  published_count: number
  lease_id: string | null
  lease_expires_at: string | null
}

type CanvasLeaseArgs = { p_user_id: string; p_version: string; p_run: string; p_lease: string }

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      assignments: {
        Row: {
          canvas_assignment_id: number
          canvas_course_id: number
          canvas_host: string
          course_id: string
          created_at: string
          dismissed_at: string | null
          reminder_revision: number
          due_at: string | null
          estimated_minutes: number | null
          html_url: string | null
          id: string
          is_completed: boolean
          points_possible: number | null
          priority: number
          submission_types: string[]
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          canvas_assignment_id: number
          canvas_course_id: number
          canvas_host: string
          course_id: string
          created_at?: string
          dismissed_at?: string | null
          reminder_revision?: number
          due_at?: string | null
          estimated_minutes?: number | null
          html_url?: string | null
          id?: string
          is_completed?: boolean
          points_possible?: number | null
          priority?: number
          submission_types?: string[]
          title: string
          updated_at?: string
          user_id: string
        }
        Update: {
          canvas_assignment_id?: number
          canvas_course_id?: number
          canvas_host?: string
          course_id?: string
          created_at?: string
          dismissed_at?: string | null
          reminder_revision?: number
          due_at?: string | null
          estimated_minutes?: number | null
          html_url?: string | null
          id?: string
          is_completed?: boolean
          points_possible?: number | null
          priority?: number
          submission_types?: string[]
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "assignments_course_id_fkey"
            columns: ["user_id", "canvas_host", "course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["user_id", "canvas_host", "id"]
          },
        ]
      }
      canvas_connections: {
        Row: CanvasConnection
        Insert: Pick<CanvasConnection, "user_id" | "canvas_host" | "encrypted_token"> & Partial<CanvasConnection>
        Update: Partial<CanvasConnection>
        Relationships: []
      }
      canvas_sync_state: {
        Row: CanvasSyncState
        Insert: Pick<CanvasSyncState, "user_id" | "connection_version"> & Partial<CanvasSyncState>
        Update: Partial<CanvasSyncState>
        Relationships: [{
          foreignKeyName: "canvas_sync_state_user_id_fkey"
          columns: ["user_id"]
          isOneToOne: true
          referencedRelation: "canvas_connections"
          referencedColumns: ["user_id"]
        }]
      }
      courses: {
        Row: {
          canvas_host: string
          term_id: number | null
          term_name: string | null
          term_start_at: string | null
          term_end_at: string | null
          course_start_at: string | null
          course_end_at: string | null
          workflow_state: string | null
          enrollments: Json | null
          last_seen_at: string | null
          archived_at: string | null
          would_archive: boolean | null
          archive_reason: string | null
          canvas_course_id: number
          color: string
          created_at: string
          id: string
          is_active: boolean
          name: string
          updated_at: string
          user_id: string
        }
        Insert: {
          canvas_host: string
          term_id?: number | null
          term_name?: string | null
          term_start_at?: string | null
          term_end_at?: string | null
          course_start_at?: string | null
          course_end_at?: string | null
          workflow_state?: string | null
          enrollments?: Json | null
          last_seen_at?: string | null
          archived_at?: string | null
          would_archive?: boolean | null
          archive_reason?: string | null
          canvas_course_id: number
          color?: string
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          canvas_host?: string
          term_id?: number | null
          term_name?: string | null
          term_start_at?: string | null
          term_end_at?: string | null
          course_start_at?: string | null
          course_end_at?: string | null
          workflow_state?: string | null
          enrollments?: Json | null
          last_seen_at?: string | null
          archived_at?: string | null
          would_archive?: boolean | null
          archive_reason?: string | null
          canvas_course_id?: number
          color?: string
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      nudge_events: {
        Row: {
          id: string
          nudge_type: string
          sent_at: string
          user_id: string
        }
        Insert: {
          id?: string
          nudge_type: string
          sent_at?: string
          user_id: string
        }
        Update: {
          id?: string
          nudge_type?: string
          sent_at?: string
          user_id?: string
        }
        Relationships: []
      }
      nudge_logs: {
        Row: {
          assignment_id: string | null
          delivery_state: string
          id: string
          reminder_revision: number
          nudge_type: string
          sent_at: string
          user_id: string
        }
        Insert: {
          assignment_id?: string | null
          delivery_state?: string
          id?: string
          reminder_revision?: number
          nudge_type: string
          sent_at?: string
          user_id: string
        }
        Update: {
          assignment_id?: string | null
          delivery_state?: string
          id?: string
          reminder_revision?: number
          nudge_type?: string
          sent_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "nudge_logs_assignment_id_fkey"
            columns: ["user_id", "assignment_id"]
            isOneToOne: false
            referencedRelation: "assignments"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      productive_windows: {
        Row: {
          day_of_week: number
          hour_of_day: number
          id: string
          score: number
          updated_at: string
          user_id: string
        }
        Insert: {
          day_of_week: number
          hour_of_day: number
          id?: string
          score?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          day_of_week?: number
          hour_of_day?: number
          id?: string
          score?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          canvas_connection_version: string
          canvas_domain: string | null
          canvas_reconnect_required: boolean
          created_at: string
          id: string
          last_synced_at: string | null
          nudge_frequency: string
          nudge_paused_until: string | null
          onboarding_complete: boolean
          quiet_hours_end: number | null
          quiet_hours_start: number | null
          stress_threshold: number
          timezone: string | null
          updated_at: string
        }
        Insert: {
          canvas_connection_version?: string
          canvas_domain?: string | null
          canvas_reconnect_required?: boolean
          created_at?: string
          id: string
          last_synced_at?: string | null
          nudge_frequency?: string
          nudge_paused_until?: string | null
          onboarding_complete?: boolean
          quiet_hours_end?: number | null
          quiet_hours_start?: number | null
          stress_threshold?: number
          timezone?: string | null
          updated_at?: string
        }
        Update: {
          canvas_connection_version?: string
          canvas_domain?: string | null
          canvas_reconnect_required?: boolean
          created_at?: string
          id?: string
          last_synced_at?: string | null
          nudge_frequency?: string
          nudge_paused_until?: string | null
          onboarding_complete?: boolean
          quiet_hours_end?: number | null
          quiet_hours_start?: number | null
          stress_threshold?: number
          timezone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          id: string
          p256dh: string
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          p256dh: string
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          p256dh?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      active_assignments: {
        Row: Database["public"]["Tables"]["assignments"]["Row"] & { course_name: string; course_color: string }
        Relationships: []
      }
    }
    Functions: {
      course_archive_reason: {
        Args: {
          evaluated_at: string
          in_roster: boolean
          end_at: string | null
          seen_at: string | null
          latest_due: string | null
          has_assignments?: boolean
          has_undated?: boolean
        }
        Returns: string
      }
      claim_canvas_sync: {
        Args: { p_user_id: string; p_version: string; p_source: string }
        Returns: Json
      }
      transition_nudges: { Args: { action: string; ids?: string[] }; Returns: number }
      claim_nudge: {
        Args: { p_user_id: string; p_assignment_id: string; p_type: string }
        Returns: string | null
      }
      finish_canvas_sync_failure: {
        Args: CanvasLeaseArgs & { p_reason: string }
        Returns: boolean
      }
      publish_canvas_sync: {
        Args: CanvasLeaseArgs & {
          p_courses: Json
          p_assignments: Json
          p_partial: boolean
          p_ciphertext?: string | null
        }
        Returns: number
      }
      renew_canvas_sync: {
        Args: CanvasLeaseArgs
        Returns: boolean
      }
      get_workload_heatmap: {
        Args: { p_user_id: string }
        Returns: {
          count: number
          due_date: string
          hour_of_day: number
          total_points: number
        }[]
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
