import * as React from "react";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * Compile-time accessible name contract for interactive UI controls.
 * Every standalone Switch, Checkbox, SelectTrigger, or icon-sized Button
 * must specify at least one of `id` (associated with a `<Label htmlFor>`),
 * `aria-label`, or `aria-labelledby` (WCAG 2.2 SC 4.1.2).
 */
export type AccessibleLabelProps =
  | { id: string; "aria-label"?: string; "aria-labelledby"?: string }
  | { id?: string; "aria-label": string; "aria-labelledby"?: string }
  | { id?: string; "aria-label"?: string; "aria-labelledby": string };

export interface FormFieldRenderProps {
  id: string;
  descriptionId?: string;
  errorId?: string;
  ariaDescribedBy?: string;
  ariaInvalid?: true;
}

const FormFieldContext = React.createContext<FormFieldRenderProps | null>(null);

export function useFormField(): FormFieldRenderProps | null {
  return React.useContext(FormFieldContext);
}

function mergeDescribedBy(
  ...ids: Array<string | undefined | false | null>
): string | undefined {
  const joined = ids.filter(Boolean).join(" ").trim();
  return joined.length > 0 ? joined : undefined;
}

export interface FormFieldProps {
  id?: string;
  label?: React.ReactNode;
  labelClassName?: string;
  labelExtra?: React.ReactNode;
  description?: React.ReactNode;
  descriptionClassName?: string;
  error?: string | null | false;
  errorClassName?: string;
  className?: string;
  children:
    | React.ReactNode
    | ((field: FormFieldRenderProps) => React.ReactNode);
}

export function FormField({
  id: explicitId,
  label,
  labelClassName,
  labelExtra,
  description,
  descriptionClassName,
  error,
  errorClassName,
  className,
  children,
}: FormFieldProps) {
  const generatedId = React.useId();
  const id = explicitId ?? generatedId;
  const descriptionId = description ? `${id}-description` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const ariaDescribedBy = mergeDescribedBy(errorId, descriptionId);
  const ariaInvalid: true | undefined = error ? true : undefined;

  const ctxValue: FormFieldRenderProps = {
    id,
    descriptionId,
    errorId,
    ariaDescribedBy,
    ariaInvalid,
  };

  return (
    <FormFieldContext.Provider value={ctxValue}>
      <div data-slot="form-field" className={cn("space-y-1.5", className)}>
        {label != null &&
          (labelExtra != null ? (
            <div className="flex items-center justify-between gap-2">
              <Label
                htmlFor={id}
                className={cn(
                  "text-xs font-medium text-muted-foreground",
                  labelClassName,
                )}
              >
                {label}
              </Label>
              {labelExtra}
            </div>
          ) : (
            <Label
              htmlFor={id}
              className={cn(
                "block text-xs font-medium text-muted-foreground",
                labelClassName,
              )}
            >
              {label}
            </Label>
          ))}

        {typeof children === "function" ? children(ctxValue) : children}

        {description != null && (
          <p
            id={descriptionId}
            data-slot="form-field-description"
            className={cn(
              "text-[11px] text-muted-foreground",
              descriptionClassName,
            )}
          >
            {description}
          </p>
        )}

        {error && (
          <p
            id={errorId}
            role="alert"
            data-slot="form-field-error"
            className={cn("text-xs text-destructive", errorClassName)}
          >
            {error}
          </p>
        )}
      </div>
    </FormFieldContext.Provider>
  );
}

export interface FormInputFieldProps
  extends Omit<React.ComponentProps<typeof Input>, "id"> {
  id?: string;
  label: React.ReactNode;
  labelClassName?: string;
  labelExtra?: React.ReactNode;
  description?: React.ReactNode;
  descriptionClassName?: string;
  error?: string | null | false;
  errorClassName?: string;
  containerClassName?: string;
  inputWrapperClassName?: string;
  trailing?: React.ReactNode;
}

export function FormInputField({
  id,
  label,
  labelClassName,
  labelExtra,
  description,
  descriptionClassName,
  error,
  errorClassName,
  containerClassName,
  inputWrapperClassName,
  trailing,
  "aria-describedby": ariaDescribedByProp,
  "aria-invalid": ariaInvalidProp,
  ...inputProps
}: FormInputFieldProps) {
  return (
    <FormField
      id={id}
      label={label}
      labelClassName={labelClassName}
      labelExtra={labelExtra}
      description={description}
      descriptionClassName={descriptionClassName}
      error={error}
      errorClassName={errorClassName}
      className={containerClassName}
    >
      {(field) => {
        const inputEl = (
          <Input
            id={field.id}
            aria-invalid={ariaInvalidProp ?? field.ariaInvalid}
            aria-describedby={mergeDescribedBy(
              field.ariaDescribedBy,
              ariaDescribedByProp,
            )}
            {...inputProps}
          />
        );
        if (!trailing) return inputEl;
        return (
          <div className={cn("flex items-center gap-2", inputWrapperClassName)}>
            {inputEl}
            {trailing}
          </div>
        );
      }}
    </FormField>
  );
}

export interface FormTextareaFieldProps
  extends Omit<React.ComponentProps<typeof Textarea>, "id"> {
  id?: string;
  label: React.ReactNode;
  labelClassName?: string;
  labelExtra?: React.ReactNode;
  description?: React.ReactNode;
  descriptionClassName?: string;
  error?: string | null | false;
  errorClassName?: string;
  containerClassName?: string;
}

export function FormTextareaField({
  id,
  label,
  labelClassName,
  labelExtra,
  description,
  descriptionClassName,
  error,
  errorClassName,
  containerClassName,
  "aria-describedby": ariaDescribedByProp,
  "aria-invalid": ariaInvalidProp,
  ...textareaProps
}: FormTextareaFieldProps) {
  return (
    <FormField
      id={id}
      label={label}
      labelClassName={labelClassName}
      labelExtra={labelExtra}
      description={description}
      descriptionClassName={descriptionClassName}
      error={error}
      errorClassName={errorClassName}
      className={containerClassName}
    >
      {(field) => (
        <Textarea
          id={field.id}
          aria-invalid={ariaInvalidProp ?? field.ariaInvalid}
          aria-describedby={mergeDescribedBy(
            field.ariaDescribedBy,
            ariaDescribedByProp,
          )}
          {...textareaProps}
        />
      )}
    </FormField>
  );
}

export interface FormSwitchFieldProps
  extends Omit<
    React.ComponentProps<typeof Switch>,
    "id" | "aria-label" | "aria-labelledby"
  > {
  id?: string;
  label: React.ReactNode;
  labelClassName?: string;
  description?: React.ReactNode;
  descriptionClassName?: string;
  error?: string | null | false;
  errorClassName?: string;
  containerClassName?: string;
}

export function FormSwitchField({
  id: explicitId,
  label,
  labelClassName,
  description,
  descriptionClassName,
  error,
  errorClassName,
  containerClassName,
  "aria-describedby": ariaDescribedByProp,
  "aria-invalid": ariaInvalidProp,
  ...switchProps
}: FormSwitchFieldProps) {
  const generatedId = React.useId();
  const id = explicitId ?? generatedId;
  const descriptionId = description ? `${id}-description` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const ariaDescribedBy = mergeDescribedBy(
    errorId,
    descriptionId,
    ariaDescribedByProp,
  );

  return (
    <div
      data-slot="form-switch-field"
      className={cn(
        "flex items-center justify-between gap-3",
        containerClassName,
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <Label
          htmlFor={id}
          className={cn(
            "cursor-pointer text-sm leading-snug font-medium text-foreground",
            labelClassName,
          )}
        >
          {label}
        </Label>
        {description != null && (
          <div
            id={descriptionId}
            className={cn("text-xs text-muted-foreground", descriptionClassName)}
          >
            {description}
          </div>
        )}
        {error && (
          <p
            id={errorId}
            role="alert"
            className={cn("text-xs text-destructive", errorClassName)}
          >
            {error}
          </p>
        )}
      </div>
      <Switch
        id={id}
        aria-invalid={ariaInvalidProp ?? (error ? true : undefined)}
        aria-describedby={ariaDescribedBy}
        {...switchProps}
      />
    </div>
  );
}

export interface FormCheckboxFieldProps
  extends Omit<
    React.ComponentProps<typeof Checkbox>,
    "id" | "aria-label" | "aria-labelledby"
  > {
  id?: string;
  label: React.ReactNode;
  labelClassName?: string;
  description?: React.ReactNode;
  descriptionClassName?: string;
  error?: string | null | false;
  errorClassName?: string;
  containerClassName?: string;
}

export function FormCheckboxField({
  id: explicitId,
  label,
  labelClassName,
  description,
  descriptionClassName,
  error,
  errorClassName,
  containerClassName,
  "aria-describedby": ariaDescribedByProp,
  "aria-invalid": ariaInvalidProp,
  ...checkboxProps
}: FormCheckboxFieldProps) {
  const generatedId = React.useId();
  const id = explicitId ?? generatedId;
  const descriptionId = description ? `${id}-description` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const ariaDescribedBy = mergeDescribedBy(
    errorId,
    descriptionId,
    ariaDescribedByProp,
  );

  return (
    <div data-slot="form-checkbox-field" className={cn("space-y-1", containerClassName)}>
      <div className="flex items-start gap-2">
        <Checkbox
          id={id}
          aria-invalid={ariaInvalidProp ?? (error ? true : undefined)}
          aria-describedby={ariaDescribedBy}
          {...checkboxProps}
        />
        <div className="min-w-0 space-y-0.5">
          <Label
            htmlFor={id}
            className={cn(
              "cursor-pointer text-xs leading-snug font-medium text-foreground",
              labelClassName,
            )}
          >
            {label}
          </Label>
          {description != null && (
            <p
              id={descriptionId}
              className={cn(
                "text-[11px] text-muted-foreground",
                descriptionClassName,
              )}
            >
              {description}
            </p>
          )}
        </div>
      </div>
      {error && (
        <p
          id={errorId}
          role="alert"
          className={cn("text-xs text-destructive", errorClassName)}
        >
          {error}
        </p>
      )}
    </div>
  );
}

export interface FormSelectFieldProps {
  id?: string;
  label: React.ReactNode;
  labelClassName?: string;
  labelExtra?: React.ReactNode;
  description?: React.ReactNode;
  descriptionClassName?: string;
  error?: string | null | false;
  errorClassName?: string;
  containerClassName?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  name?: string;
  placeholder?: string;
  triggerClassName?: string;
  triggerSize?: "sm" | "default";
  contentClassName?: string;
  children: React.ReactNode;
}

export function FormSelectField({
  id,
  label,
  labelClassName,
  labelExtra,
  description,
  descriptionClassName,
  error,
  errorClassName,
  containerClassName,
  value,
  defaultValue,
  onValueChange,
  disabled,
  name,
  placeholder,
  triggerClassName,
  triggerSize = "default",
  contentClassName,
  children,
}: FormSelectFieldProps) {
  return (
    <FormField
      id={id}
      label={label}
      labelClassName={labelClassName}
      labelExtra={labelExtra}
      description={description}
      descriptionClassName={descriptionClassName}
      error={error}
      errorClassName={errorClassName}
      className={containerClassName}
    >
      {(field) => (
        <Select
          value={value}
          defaultValue={defaultValue}
          onValueChange={onValueChange}
          disabled={disabled}
          name={name}
        >
          <SelectTrigger
            id={field.id}
            size={triggerSize}
            className={cn("w-full", triggerClassName)}
            aria-invalid={field.ariaInvalid}
            aria-describedby={field.ariaDescribedBy}
          >
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent className={contentClassName}>{children}</SelectContent>
        </Select>
      )}
    </FormField>
  );
}
